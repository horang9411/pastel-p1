#!/usr/bin/env python3
"""StockFlow local companion.

Runs only on 127.0.0.1 and lets the StockFlow web UI control a dedicated
Chrome window after the user signs in to Firstmall.
"""

from __future__ import annotations

import json
import re
import signal
import threading
import time
import warnings
from collections import OrderedDict
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

warnings.filterwarnings(
    "ignore",
    message="urllib3 v2 only supports OpenSSL.*",
)

from selenium import webdriver
from selenium.common.exceptions import TimeoutException
from selenium.webdriver.common.by import By
from selenium.webdriver.common.keys import Keys
from selenium.webdriver.support import expected_conditions as EC
from selenium.webdriver.support.ui import WebDriverWait


HOST = "127.0.0.1"
PORT = 8765
ADMIN_URL = "https://pastelclay.com/admin/goods/catalog"
ALLOWED_ORIGINS = {
    "http://localhost:3000",
    "http://127.0.0.1:3000",
    "https://stockflow-inventory-review.pastelcraft33.chatgpt.site",
}
PROFILE_DIR = Path(__file__).resolve().parent / "chrome-profile"

driver: webdriver.Chrome | None = None
state_lock = threading.RLock()
service_state: dict[str, Any] = {
    "session": "disconnected",
    "job": {
        "state": "idle",
        "total": 0,
        "processed": 0,
        "currentProduct": "",
        "results": [],
        "message": "",
    },
}


def clean_text(value: Any) -> str:
    text = str(value or "")
    text = re.sub(r"\[.*?\]|\(.*?\)", "", text)
    return re.sub(r"\s+", " ", text).strip()


def snapshot() -> dict[str, Any]:
    with state_lock:
        return json.loads(json.dumps(service_state, ensure_ascii=False))


def update_job(**values: Any) -> None:
    with state_lock:
        service_state["job"].update(values)


def handle_alert(browser: webdriver.Chrome, timeout: float = 2) -> str | None:
    try:
        alert = WebDriverWait(browser, timeout).until(EC.alert_is_present())
        message = alert.text
        alert.accept()
        time.sleep(0.4)
        return message
    except Exception:
        return None


def click_radio(browser: webdriver.Chrome, wait: WebDriverWait, heading: str, label: str) -> None:
    if heading == "노출 여부" and label == "노출":
        label_xpath = (
            "//th[contains(normalize-space(.), '노출 여부')]/following-sibling::td"
            "//label[contains(normalize-space(.), '노출') and "
            "not(contains(normalize-space(.), '미노출'))]"
        )
    else:
        label_xpath = (
            f"//th[contains(normalize-space(.), '{heading}')]/following-sibling::td"
            f"//label[contains(normalize-space(.), '{label}')]"
        )
    element = wait.until(EC.element_to_be_clickable((By.XPATH, label_xpath)))
    inputs = element.find_elements(
        By.XPATH, ".//input[@type='radio'] | ./preceding-sibling::input[@type='radio']"
    )
    if not inputs or not inputs[0].is_selected():
        browser.execute_script("arguments[0].click();", element)


def apply_stock_state(
    browser: webdriver.Chrome,
    wait: WebDriverWait,
    total_stock: int,
    was_displayed: bool,
) -> None:
    click_radio(browser, wait, "판매 상태", "정상" if total_stock > 0 else "품절")
    target_display = "미노출" if not was_displayed and total_stock == 0 else "노출"
    click_radio(browser, wait, "노출 여부", target_display)


def is_currently_displayed(browser: webdriver.Chrome) -> bool:
    xpath = (
        "//th[contains(normalize-space(.), '노출 여부')]/following-sibling::td"
        "//label[contains(normalize-space(.), '노출') and "
        "not(contains(normalize-space(.), '미노출'))]"
    )
    try:
        label = browser.find_element(By.XPATH, xpath)
        inputs = label.find_elements(
            By.XPATH, ".//input[@type='radio'] | ./preceding-sibling::input[@type='radio']"
        )
        return bool(inputs and inputs[0].is_selected())
    except Exception:
        return True


def find_exact_product(browser: webdriver.Chrome, product_name: str):
    table_rows = browser.find_elements(
        By.XPATH, "//table[contains(@class, 'grid')]//tbody/tr | //table//tbody/tr"
    )
    matches = []
    for table_row in table_rows:
        try:
            links = table_row.find_elements(By.XPATH, ".//a[contains(@href, 'goods')]")
            if any(clean_text(link.text) == product_name for link in links):
                button = table_row.find_element(By.XPATH, ".//button[contains(normalize-space(.), '수정')]")
                display_name = next(
                    link.text.strip() for link in links if clean_text(link.text) == product_name
                )
                matches.append((button, display_name))
        except Exception:
            continue
    if len(matches) != 1:
        return None, "", len(matches)
    return matches[0][0], matches[0][1], 1


def save_main_product(browser: webdriver.Chrome, wait: WebDriverWait) -> None:
    save_button = wait.until(
        EC.element_to_be_clickable((By.XPATH, "//button[@onclick=\"goods_save('view')\"]"))
    )
    browser.execute_script("arguments[0].click();", save_button)
    time.sleep(1)
    handle_alert(browser)


def result_for(row: dict[str, Any], status: str, message: str, **extra: Any) -> dict[str, Any]:
    return {
        "id": row["id"],
        "status": status,
        "message": message,
        "product": row["cleanProduct"],
        "option": row.get("cleanOption", ""),
        **extra,
    }


def process_single_product(
    browser: webdriver.Chrome,
    wait: WebDriverWait,
    group: list[dict[str, Any]],
    selected_name: str,
    displayed: bool,
) -> list[dict[str, Any]]:
    if len(group) != 1:
        return [
            result_for(row, "error", "단독 상품이 여러 행으로 중복되었습니다.")
            for row in group
        ]

    row = group[0]
    stock_input = wait.until(EC.presence_of_element_located((By.NAME, "stock[]")))
    current_stock = int(stock_input.get_attribute("value") or 0)
    new_stock = max(0, current_stock + int(row["quantity"]))
    browser.execute_script(
        "arguments[0].value = arguments[1]; "
        "arguments[0].dispatchEvent(new Event('input', {bubbles:true})); "
        "arguments[0].dispatchEvent(new Event('change', {bubbles:true}));",
        stock_input,
        str(new_stock),
    )
    apply_stock_state(browser, wait, new_stock, displayed)
    save_main_product(browser, wait)
    return [
        result_for(
            row,
            "success",
            "재고 변경 완료",
            currentStock=current_stock,
            newStock=new_stock,
            selectedProduct=selected_name,
        )
    ]


def process_option_product(
    browser: webdriver.Chrome,
    wait: WebDriverWait,
    group: list[dict[str, Any]],
    option_button,
    selected_name: str,
    displayed: bool,
) -> list[dict[str, Any]]:
    main_window = browser.current_window_handle
    browser.execute_script("arguments[0].click();", option_button)
    wait.until(lambda current: len(current.window_handles) > 1)
    popup = next(handle for handle in browser.window_handles if handle != main_window)
    browser.switch_to.window(popup)
    time.sleep(0.8)

    option_rows = browser.find_elements(
        By.XPATH, "//tr[contains(@class, 'optionTr') or contains(@class, 'Tr')]"
    )
    option_map: dict[str, list[Any]] = {}
    for option_row in option_rows:
        try:
            name_input = option_row.find_element(By.CSS_SELECTOR, "input[name='option1']")
            option_name = clean_text(name_input.get_attribute("value"))
            if option_name:
                option_map.setdefault(option_name, []).append(option_row)
        except Exception:
            continue

    pending_results = []
    updated_ids = set()
    for row in group:
        option_name = row.get("cleanOption", "")
        matches = option_map.get(option_name, [])
        if len(matches) != 1:
            message = "옵션을 찾지 못했습니다." if not matches else "같은 이름의 옵션이 여러 개입니다."
            pending_results.append(result_for(row, "error", message))
            continue
        option_row = matches[0]
        stock_inputs = option_row.find_elements(By.NAME, "stock")
        if not stock_inputs:
            stock_inputs = option_row.find_elements(By.NAME, "stock[]")
        if len(stock_inputs) != 1:
            pending_results.append(result_for(row, "error", "옵션 재고 입력칸을 확인할 수 없습니다."))
            continue
        stock_input = stock_inputs[0]
        current_stock = int(stock_input.get_attribute("value") or 0)
        new_stock = max(0, current_stock + int(row["quantity"]))
        stock_input.click()
        stock_input.send_keys(Keys.COMMAND, "a")
        stock_input.send_keys(str(new_stock))
        pending_results.append(
            result_for(
                row,
                "pending",
                "저장 대기",
                currentStock=current_stock,
                newStock=new_stock,
                selectedProduct=selected_name,
            )
        )
        updated_ids.add(row["id"])

    if not updated_ids:
        browser.close()
        browser.switch_to.window(main_window)
        return pending_results

    total_stock = 0
    for option_rows_for_name in option_map.values():
        for option_row in option_rows_for_name:
            try:
                inputs = option_row.find_elements(By.NAME, "stock") or option_row.find_elements(
                    By.NAME, "stock[]"
                )
                if inputs:
                    total_stock += max(0, int(inputs[0].get_attribute("value") or 0))
            except Exception:
                continue

    confirm_buttons = browser.find_elements(
        By.XPATH, "//button[contains(normalize-space(.), '확인') or contains(normalize-space(.), '저장')]"
    )
    if not confirm_buttons:
        raise RuntimeError("옵션 저장 버튼을 찾을 수 없습니다.")
    browser.execute_script("arguments[0].click();", confirm_buttons[0])
    time.sleep(0.8)
    handle_alert(browser)
    browser.switch_to.window(main_window)
    time.sleep(0.8)

    apply_stock_state(browser, wait, total_stock, displayed)
    save_main_product(browser, wait)
    for item in pending_results:
        if item["status"] == "pending":
            item["status"] = "success"
            item["message"] = "재고 변경 완료"
    return pending_results


def run_inventory_job(rows: list[dict[str, Any]]) -> None:
    global driver
    grouped: OrderedDict[str, list[dict[str, Any]]] = OrderedDict()
    for row in rows:
        grouped.setdefault(row["cleanProduct"], []).append(row)

    all_results: list[dict[str, Any]] = []
    update_job(
        state="running",
        total=len(rows),
        processed=0,
        currentProduct="",
        results=[],
        message="재고 변경을 시작합니다.",
    )

    try:
        if driver is None:
            raise RuntimeError("Chrome 연결이 없습니다.")
        wait = WebDriverWait(driver, 10)
        for product_name, group in grouped.items():
            update_job(currentProduct=product_name, message=f"{product_name} 처리 중")
            try:
                driver.get(ADMIN_URL)
                search = wait.until(EC.presence_of_element_located((By.NAME, "keyword")))
                search.clear()
                search.send_keys(product_name)
                search.send_keys(Keys.ENTER)
                wait.until(
                    EC.presence_of_all_elements_located(
                        (By.XPATH, "//button[contains(normalize-space(.), '수정')]")
                    )
                )
                button, selected_name, match_count = find_exact_product(driver, product_name)
                if match_count != 1 or button is None:
                    message = (
                        "일치하는 상품을 찾지 못했습니다."
                        if match_count == 0
                        else "같은 이름의 상품이 여러 개 검색되었습니다."
                    )
                    group_results = [result_for(row, "error", message) for row in group]
                else:
                    driver.execute_script("arguments[0].click();", button)
                    time.sleep(1.2)
                    displayed = is_currently_displayed(driver)
                    option_buttons = driver.find_elements(By.ID, "optionMake")
                    has_options = bool(option_buttons and option_buttons[0].is_displayed())
                    group_results = (
                        process_option_product(
                            driver,
                            wait,
                            group,
                            option_buttons[0],
                            selected_name,
                            displayed,
                        )
                        if has_options
                        else process_single_product(
                            driver, wait, group, selected_name, displayed
                        )
                    )
            except TimeoutException:
                group_results = [
                    result_for(row, "error", "화면 응답 시간이 초과되었습니다.") for row in group
                ]
            except Exception as exc:
                group_results = [
                    result_for(row, "error", f"처리 오류: {str(exc)[:160]}") for row in group
                ]

            all_results.extend(group_results)
            update_job(processed=len(all_results), results=all_results)

        success_count = sum(item["status"] == "success" for item in all_results)
        error_count = len(all_results) - success_count
        update_job(
            state="complete",
            currentProduct="",
            message=f"완료: 성공 {success_count}건, 확인 필요 {error_count}건",
            results=all_results,
            processed=len(all_results),
        )
    except Exception as exc:
        update_job(state="failed", message=str(exc), currentProduct="")


def start_chrome() -> None:
    global driver
    if driver is not None:
        try:
            driver.current_url
            driver.get(ADMIN_URL)
            with state_lock:
                service_state["session"] = "login_required"
            return
        except Exception:
            try:
                driver.quit()
            except Exception:
                pass
            driver = None

    PROFILE_DIR.mkdir(parents=True, exist_ok=True)
    options = webdriver.ChromeOptions()
    options.add_argument("--start-maximized")
    options.add_argument(f"--user-data-dir={PROFILE_DIR}")
    options.add_argument("--disable-features=Translate")
    driver = webdriver.Chrome(options=options)
    driver.get(ADMIN_URL)
    with state_lock:
        service_state["session"] = "login_required"


def verify_login() -> bool:
    if driver is None:
        return False
    try:
        driver.get(ADMIN_URL)
        WebDriverWait(driver, 8).until(EC.presence_of_element_located((By.NAME, "keyword")))
        with state_lock:
            service_state["session"] = "ready"
        return True
    except Exception:
        with state_lock:
            service_state["session"] = "login_required"
        return False


class Handler(BaseHTTPRequestHandler):
    server_version = "StockFlowCompanion/1.0"

    def log_message(self, format: str, *args: Any) -> None:
        if self.requestline.startswith("GET /status "):
            return
        print(f"[StockFlow] {self.address_string()} - {format % args}")

    def _origin(self) -> str:
        return self.headers.get("Origin", "")

    def _cors_allowed(self) -> bool:
        origin = self._origin()
        return not origin or origin in ALLOWED_ORIGINS

    def _send(self, status: int, payload: dict[str, Any]) -> None:
        encoded = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        origin = self._origin()
        if origin in ALLOWED_ORIGINS:
            self.send_header("Access-Control-Allow-Origin", origin)
            self.send_header("Vary", "Origin")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(encoded)))
        self.end_headers()
        self.wfile.write(encoded)

    def _json_body(self) -> dict[str, Any]:
        length = int(self.headers.get("Content-Length", "0"))
        if length > 1_000_000:
            raise ValueError("요청 데이터가 너무 큽니다.")
        return json.loads(self.rfile.read(length) or b"{}")

    def do_OPTIONS(self) -> None:
        if not self._cors_allowed():
            self._send(403, {"ok": False, "message": "허용되지 않은 웹사이트입니다."})
            return
        self._send(204, {})

    def do_GET(self) -> None:
        if not self._cors_allowed():
            self._send(403, {"ok": False, "message": "허용되지 않은 웹사이트입니다."})
            return
        if self.path in {"/health", "/status"}:
            self._send(200, {"ok": True, **snapshot()})
            return
        self._send(404, {"ok": False, "message": "주소를 찾을 수 없습니다."})

    def do_POST(self) -> None:
        if not self._cors_allowed():
            self._send(403, {"ok": False, "message": "허용되지 않은 웹사이트입니다."})
            return
        try:
            payload = self._json_body()
            if self.path == "/session/start":
                start_chrome()
                self._send(200, {"ok": True, **snapshot()})
                return
            if self.path == "/session/verify":
                verified = verify_login()
                self._send(
                    200 if verified else 409,
                    {
                        "ok": verified,
                        "message": "로그인 확인 완료" if verified else "로그인을 확인하지 못했습니다.",
                        **snapshot(),
                    },
                )
                return
            if self.path == "/jobs/start":
                current = snapshot()
                if current["session"] != "ready":
                    self._send(409, {"ok": False, "message": "먼저 퍼스트몰 로그인을 확인해 주세요."})
                    return
                if current["job"]["state"] == "running":
                    self._send(409, {"ok": False, "message": "이미 작업이 진행 중입니다."})
                    return
                rows = payload.get("rows", [])
                if not payload.get("confirmed") or not isinstance(rows, list) or not rows:
                    self._send(400, {"ok": False, "message": "실행 확인과 작업 데이터가 필요합니다."})
                    return
                if len(rows) > 5_000:
                    self._send(400, {"ok": False, "message": "한 번에 최대 5,000행까지 처리할 수 있습니다."})
                    return
                required = {"id", "cleanProduct", "cleanOption", "quantity"}
                if any(not required.issubset(row) for row in rows):
                    self._send(400, {"ok": False, "message": "작업 데이터 형식이 올바르지 않습니다."})
                    return
                threading.Thread(target=run_inventory_job, args=(rows,), daemon=True).start()
                self._send(202, {"ok": True, "message": "작업을 시작했습니다.", **snapshot()})
                return
            self._send(404, {"ok": False, "message": "주소를 찾을 수 없습니다."})
        except Exception as exc:
            self._send(500, {"ok": False, "message": str(exc)})


def shutdown(*_: Any) -> None:
    global driver
    if driver is not None:
        try:
            driver.quit()
        except Exception:
            pass
    raise KeyboardInterrupt


if __name__ == "__main__":
    signal.signal(signal.SIGTERM, shutdown)
    print(f"StockFlow 연결 프로그램이 http://{HOST}:{PORT} 에서 실행 중입니다.")
    print("이 창을 닫으면 재고 자동화 연결도 종료됩니다.")
    try:
        ThreadingHTTPServer((HOST, PORT), Handler).serve_forever()
    except KeyboardInterrupt:
        print("\nStockFlow 연결 프로그램을 종료합니다.")
