"use client";

import { ChangeEvent, DragEvent, useEffect, useMemo, useRef, useState } from "react";
import * as XLSX from "xlsx";

type RawRow = Record<string, unknown>;

type InventoryRow = {
  id: number;
  product: string;
  cleanProduct: string;
  option: string;
  cleanOption: string;
  quantity: number | null;
  status: "ready" | "warning" | "error";
  message: string;
  raw: RawRow;
};

type AutomationResult = {
  id: number;
  status: "success" | "error" | "pending";
  message: string;
  product: string;
  option: string;
  currentStock?: number;
  newStock?: number;
  selectedProduct?: string;
};

type CompanionState = {
  ok: boolean;
  session: "disconnected" | "login_required" | "ready";
  job: {
    state: "idle" | "running" | "complete" | "failed";
    total: number;
    processed: number;
    currentProduct: string;
    results: AutomationResult[];
    message: string;
  };
};

const requiredColumns = ["상품명", "수량"];
const adminUrl = "https://pastelclay.com/admin/goods/catalog";
const companionUrl = "http://127.0.0.1:8765";

function cleanText(value: unknown) {
  return String(value ?? "")
    .replace(/\[.*?\]|\(.*?\)/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function parseQuantity(value: unknown) {
  if (value === null || value === undefined || String(value).trim() === "") {
    return null;
  }
  const parsed = Number(String(value).replace(/,/g, "").trim());
  return Number.isFinite(parsed) && Number.isInteger(parsed) ? parsed : null;
}

function normalizeRows(rows: RawRow[]) {
  const seen = new Map<string, number>();

  return rows.map<InventoryRow>((raw, index) => {
    const product = String(raw["상품명"] ?? "").trim();
    const option = String(raw["옵션"] ?? "").trim();
    const cleanProduct = cleanText(product);
    const cleanOption = cleanText(option);
    const quantity = parseQuantity(raw["수량"]);
    const key = `${cleanProduct}|||${cleanOption}`;
    const count = (seen.get(key) ?? 0) + 1;
    seen.set(key, count);

    if (!cleanProduct) {
      return {
        id: index + 1,
        product,
        cleanProduct,
        option,
        cleanOption,
        quantity,
        status: "error",
        message: "상품명이 비어 있습니다.",
        raw,
      };
    }

    if (quantity === null) {
      return {
        id: index + 1,
        product,
        cleanProduct,
        option,
        cleanOption,
        quantity,
        status: "error",
        message: "수량은 정수로 입력해 주세요.",
        raw,
      };
    }

    if (count > 1) {
      return {
        id: index + 1,
        product,
        cleanProduct,
        option,
        cleanOption,
        quantity,
        status: "warning",
        message: "같은 상품과 옵션이 중복되었습니다.",
        raw,
      };
    }

    return {
      id: index + 1,
      product,
      cleanProduct,
      option,
      cleanOption,
      quantity,
      status: "ready",
      message: "검토 완료",
      raw,
    };
  });
}

function formatSigned(value: number | null) {
  if (value === null) return "—";
  return value > 0 ? `+${value.toLocaleString("ko-KR")}` : value.toLocaleString("ko-KR");
}

export default function Home() {
  const inputRef = useRef<HTMLInputElement>(null);
  const [fileName, setFileName] = useState("");
  const [sheetName, setSheetName] = useState("");
  const [rows, setRows] = useState<InventoryRow[]>([]);
  const [error, setError] = useState("");
  const [dragging, setDragging] = useState(false);
  const [query, setQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [companion, setCompanion] = useState<CompanionState | null>(null);
  const [connectionBusy, setConnectionBusy] = useState(false);
  const [automationError, setAutomationError] = useState("");

  useEffect(() => {
    let active = true;

    async function refreshCompanion() {
      try {
        const response = await fetch(`${companionUrl}/status`, { cache: "no-store" });
        if (!response.ok) throw new Error();
        const next = (await response.json()) as CompanionState;
        if (active) {
          setCompanion(next);
          setAutomationError("");
        }
      } catch {
        if (active) setCompanion(null);
      }
    }

    void refreshCompanion();
    const interval = window.setInterval(refreshCompanion, 1500);
    return () => {
      active = false;
      window.clearInterval(interval);
    };
  }, []);

  const summary = useMemo(() => {
    const ready = rows.filter((row) => row.status === "ready").length;
    const warnings = rows.filter((row) => row.status === "warning").length;
    const errors = rows.filter((row) => row.status === "error").length;
    const products = new Set(rows.map((row) => row.cleanProduct).filter(Boolean)).size;
    const change = rows.reduce((sum, row) => sum + (row.quantity ?? 0), 0);
    return { ready, warnings, errors, products, change };
  }, [rows]);

  const filteredRows = useMemo(() => {
    const keyword = cleanText(query).toLowerCase();
    return rows.filter((row) => {
      const matchesStatus = statusFilter === "all" || row.status === statusFilter;
      const matchesQuery =
        !keyword ||
        row.cleanProduct.toLowerCase().includes(keyword) ||
        row.cleanOption.toLowerCase().includes(keyword);
      return matchesStatus && matchesQuery;
    });
  }, [query, rows, statusFilter]);

  const automationResults = useMemo(
    () => new Map((companion?.job.results ?? []).map((result) => [result.id, result])),
    [companion],
  );

  async function companionRequest(path: string, body: Record<string, unknown> = {}) {
    setConnectionBusy(true);
    setAutomationError("");
    try {
      const response = await fetch(`${companionUrl}${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.message || "연결 프로그램 요청에 실패했습니다.");
      setCompanion(payload as CompanionState);
      return payload;
    } catch (requestError) {
      const message =
        requestError instanceof Error
          ? requestError.message
          : "연결 프로그램을 확인하지 못했습니다.";
      setAutomationError(message);
      return null;
    } finally {
      setConnectionBusy(false);
    }
  }

  async function startAutomation() {
    if (summary.errors || summary.warnings) {
      setAutomationError("오류와 중복 항목을 모두 해결한 후 실행해 주세요.");
      return;
    }
    const confirmed = window.confirm(
      `${summary.products}개 상품, ${rows.length}개 행의 실제 재고를 변경합니다.\n\n` +
        "이 작업은 퍼스트몰에 바로 저장됩니다. 계속하시겠습니까?",
    );
    if (!confirmed) return;

    await companionRequest("/jobs/start", {
      confirmed: true,
      rows: rows.map((row) => ({
        id: row.id,
        cleanProduct: row.cleanProduct,
        cleanOption: row.cleanOption,
        quantity: row.quantity,
      })),
    });
  }

  async function loadFile(file?: File) {
    if (!file) return;
    setError("");

    const extension = file.name.split(".").pop()?.toLowerCase();
    if (!["xlsx", "xls", "csv"].includes(extension ?? "")) {
      setRows([]);
      setFileName("");
      setError("엑셀 또는 CSV 파일만 올릴 수 있습니다.");
      return;
    }

    try {
      const workbook = XLSX.read(await file.arrayBuffer(), { type: "array" });
      const firstSheet = workbook.SheetNames[0];
      const data = XLSX.utils.sheet_to_json<RawRow>(workbook.Sheets[firstSheet], {
        defval: "",
      });
      const headers = data.length ? Object.keys(data[0]) : [];
      const missing = requiredColumns.filter((column) => !headers.includes(column));

      if (missing.length) {
        setRows([]);
        setFileName(file.name);
        setSheetName(firstSheet);
        setError(`필수 열이 없습니다: ${missing.join(", ")}`);
        return;
      }

      setRows(normalizeRows(data));
      setFileName(file.name);
      setSheetName(firstSheet);
      setQuery("");
      setStatusFilter("all");
    } catch {
      setRows([]);
      setFileName("");
      setError("파일을 읽지 못했습니다. 파일이 손상되지 않았는지 확인해 주세요.");
    }
  }

  function handleFileChange(event: ChangeEvent<HTMLInputElement>) {
    void loadFile(event.target.files?.[0]);
    event.target.value = "";
  }

  function handleDrop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    setDragging(false);
    void loadFile(event.dataTransfer.files?.[0]);
  }

  function downloadReviewedFile() {
    const outputRows = rows.map((row) => ({
      ...row.raw,
      기존값: automationResults.get(row.id)?.currentStock ?? "",
      수정값: automationResults.get(row.id)?.newStock ?? "",
      처리결과: automationResults.get(row.id)
        ? automationResults.get(row.id)?.status === "success"
          ? "성공"
          : `오류: ${automationResults.get(row.id)?.message}`
        : row.status === "error"
          ? `검토 오류: ${row.message}`
          : row.status === "warning"
            ? `확인 필요: ${row.message}`
            : "검토 완료 · 실행 전",
      작업선택_상품명:
        automationResults.get(row.id)?.selectedProduct ?? row.cleanProduct,
      정제_옵션명: row.cleanOption,
    }));
    const sheet = XLSX.utils.json_to_sheet(outputRows);
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, sheet, "재고 변경 검토");
    const safeName = fileName.replace(/\.(xlsx|xls|csv)$/i, "") || "재고자료";
    XLSX.writeFile(workbook, `${safeName}_검토완료.xlsx`);
  }

  return (
    <main>
      <header className="topbar">
        <a className="brand" href="#top" aria-label="StockFlow 홈">
          <span className="brand-mark" aria-hidden="true">
            S
          </span>
          <span>
            <strong>StockFlow</strong>
            <small>재고 변경 작업실</small>
          </span>
        </a>
        <nav aria-label="주요 메뉴">
          <a className="nav-link active" href="#workspace">
            작업실
          </a>
          <a className="nav-link" href="#guide">
            이용안내
          </a>
          <a className="admin-link" href={adminUrl} target="_blank" rel="noreferrer">
            퍼스트몰 열기 <span aria-hidden="true">↗</span>
          </a>
        </nav>
      </header>

      <section className="hero" id="top">
        <div className="eyebrow">
          <span className="pulse" />
          BETA · 파일 검토 기능
        </div>
        <h1>
          복잡한 재고 변경을
          <br />
          <span>한눈에, 안전하게.</span>
        </h1>
        <p>
          엑셀을 올리면 상품명과 옵션, 증감 수량을 먼저 검사합니다.
          <br className="desktop-break" /> 실행 전에 오류와 중복을 찾아 실수를 줄여보세요.
        </p>
        <div className="hero-chips" aria-label="주요 기능">
          <span>엑셀 자동 검증</span>
          <span>상품명 정제</span>
          <span>변경 계획 미리보기</span>
          <span>퍼스트몰 자동 반영</span>
        </div>
      </section>

      <section className="workspace" id="workspace">
        <div className="workspace-heading">
          <div>
            <span className="step-label">STEP 01</span>
            <h2>작업 파일을 올려주세요</h2>
            <p>
              첫 번째 시트에 <b>상품명</b>, <b>옵션</b>, <b>수량</b> 열을 준비해 주세요.
              옵션 없는 상품은 옵션 칸을 비워도 됩니다.
            </p>
          </div>
          <button className="template-button" type="button" onClick={() => {
            const sheet = XLSX.utils.json_to_sheet([
              { 상품명: "예시 상품 [A-01]", 옵션: "화이트", 수량: 10 },
              { 상품명: "예시 상품 [A-01]", 옵션: "블랙", 수량: -2 },
              { 상품명: "단독 상품", 옵션: "", 수량: 5 },
            ]);
            const workbook = XLSX.utils.book_new();
            XLSX.utils.book_append_sheet(workbook, sheet, "재고 변경");
            XLSX.writeFile(workbook, "재고변경_양식.xlsx");
          }}>
            양식 내려받기
          </button>
        </div>

        <div
          className={`dropzone ${dragging ? "dragging" : ""} ${rows.length ? "has-file" : ""}`}
          onDragEnter={(event) => {
            event.preventDefault();
            setDragging(true);
          }}
          onDragOver={(event) => event.preventDefault()}
          onDragLeave={() => setDragging(false)}
          onDrop={handleDrop}
        >
          <input
            ref={inputRef}
            type="file"
            accept=".xlsx,.xls,.csv"
            onChange={handleFileChange}
            aria-label="재고 엑셀 파일 선택"
          />
          <div className="upload-icon" aria-hidden="true">
            <span>↑</span>
          </div>
          {rows.length ? (
            <>
              <strong>{fileName}</strong>
              <p>
                {sheetName} 시트 · {rows.length.toLocaleString("ko-KR")}행을 불러왔습니다.
              </p>
              <button type="button" onClick={() => inputRef.current?.click()}>
                다른 파일 선택
              </button>
            </>
          ) : (
            <>
              <strong>파일을 여기로 끌어오세요</strong>
              <p>또는 아래 버튼을 눌러 파일을 선택하세요</p>
              <button type="button" onClick={() => inputRef.current?.click()}>
                엑셀 파일 선택
              </button>
              <small>지원 형식 · XLSX, XLS, CSV</small>
            </>
          )}
        </div>

        {error && (
          <div className="error-banner" role="alert">
            <span aria-hidden="true">!</span>
            <div>
              <strong>파일을 확인해 주세요</strong>
              <p>{error}</p>
            </div>
          </div>
        )}
      </section>

      <section className={`review ${rows.length ? "visible" : ""}`} aria-live="polite">
        <div className="review-heading">
          <div>
            <span className="step-label">STEP 02</span>
            <h2>변경 내용을 확인하세요</h2>
          </div>
          <div className="review-actions">
            <button
              className="secondary-button"
              type="button"
              onClick={downloadReviewedFile}
              disabled={!rows.length}
            >
              검토 결과 내려받기
            </button>
            <a className="secondary-button link-button" href="#automation">
              자동 반영 준비하기
            </a>
          </div>
        </div>

        <div className="summary-grid">
          <article>
            <small>고유 상품</small>
            <strong>{summary.products.toLocaleString("ko-KR")}</strong>
            <span>개</span>
          </article>
          <article>
            <small>검토 완료</small>
            <strong>{summary.ready.toLocaleString("ko-KR")}</strong>
            <span>행</span>
          </article>
          <article className={summary.warnings ? "attention" : ""}>
            <small>확인 필요</small>
            <strong>{summary.warnings.toLocaleString("ko-KR")}</strong>
            <span>행</span>
          </article>
          <article className={summary.errors ? "danger" : ""}>
            <small>오류</small>
            <strong>{summary.errors.toLocaleString("ko-KR")}</strong>
            <span>행</span>
          </article>
          <article className="change-total">
            <small>총 증감 수량</small>
            <strong>{formatSigned(summary.change)}</strong>
            <span>개</span>
          </article>
        </div>

        <div className="table-card">
          <div className="table-tools">
            <label className="search-box">
              <span aria-hidden="true">⌕</span>
              <input
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="상품명 또는 옵션 검색"
              />
            </label>
            <label className="filter-box">
              <span>상태</span>
              <select
                value={statusFilter}
                onChange={(event) => setStatusFilter(event.target.value)}
              >
                <option value="all">전체</option>
                <option value="ready">검토 완료</option>
                <option value="warning">확인 필요</option>
                <option value="error">오류</option>
              </select>
            </label>
          </div>

          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  <th>행</th>
                  <th>상품명</th>
                  <th>옵션</th>
                  <th className="number-cell">증감 수량</th>
                  <th>검토 상태</th>
                </tr>
              </thead>
              <tbody>
                {filteredRows.map((row) => (
                  <tr key={row.id}>
                    <td className="row-number">{row.id}</td>
                    <td>
                      <strong>{row.cleanProduct || "—"}</strong>
                      {row.product !== row.cleanProduct && row.product && (
                        <small className="original-value">원본 · {row.product}</small>
                      )}
                    </td>
                    <td>{row.cleanOption || <span className="muted">단독 상품</span>}</td>
                    <td className={`number-cell ${row.quantity && row.quantity < 0 ? "minus" : "plus"}`}>
                      {formatSigned(row.quantity)}
                    </td>
                    <td>
                      <span
                        className={`status-pill ${
                          automationResults.get(row.id)?.status === "success"
                            ? "success"
                            : automationResults.get(row.id)?.status === "error"
                              ? "error"
                              : row.status
                        }`}
                      >
                        {automationResults.get(row.id)?.status === "success"
                          ? "반영 완료"
                          : automationResults.get(row.id)?.status === "error"
                            ? "반영 오류"
                            : row.status === "ready"
                              ? "검토 완료"
                              : row.status === "warning"
                                ? "확인 필요"
                                : "오류"}
                      </span>
                      {automationResults.get(row.id) ? (
                        <small className="row-message">
                          {automationResults.get(row.id)?.currentStock !== undefined
                            ? `${automationResults.get(row.id)?.currentStock} → ${automationResults.get(row.id)?.newStock} · `
                            : ""}
                          {automationResults.get(row.id)?.message}
                        </small>
                      ) : (
                        row.status !== "ready" && (
                          <small className="row-message">{row.message}</small>
                        )
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {!filteredRows.length && (
              <div className="empty-filter">조건에 맞는 항목이 없습니다.</div>
            )}
          </div>
        </div>
      </section>

      <section className="automation-card" id="automation">
        <div className="automation-heading">
          <div>
            <span className="step-label">STEP 03</span>
            <h2>퍼스트몰에 실제 반영하세요</h2>
            <p>
              연결 프로그램이 전용 Chrome 창을 열고 상품 검색부터 재고 저장까지 직접 처리합니다.
              로그인 정보는 웹사이트로 전달되지 않습니다.
            </p>
          </div>
          <span
            className={`connection-badge ${
              companion?.session === "ready"
                ? "connected"
                : companion
                  ? "waiting"
                  : "offline"
            }`}
          >
            <i />
            {companion?.session === "ready"
              ? "로그인 연결됨"
              : companion
                ? "로그인 확인 필요"
                : "연결 프로그램 꺼짐"}
          </span>
        </div>

        <div className="automation-steps">
          <article className={companion ? "done" : "current"}>
            <span>1</span>
            <div>
              <strong>연결 프로그램 켜기</strong>
              <p>P1 폴더의 start-automation.command를 더블클릭합니다.</p>
            </div>
          </article>
          <article className={companion?.session === "ready" ? "done" : companion ? "current" : ""}>
            <span>2</span>
            <div>
              <strong>Chrome 로그인</strong>
              <p>전용 Chrome 창에서 퍼스트몰 로그인을 완료합니다.</p>
            </div>
          </article>
          <article className={companion?.job.state === "complete" ? "done" : ""}>
            <span>3</span>
            <div>
              <strong>실제 재고 반영</strong>
              <p>최종 확인 후 상품별 재고와 판매 상태를 저장합니다.</p>
            </div>
          </article>
        </div>

        <div className="automation-controls">
          {!companion ? (
            <div className="offline-help">
              <strong>연결 프로그램이 아직 실행되지 않았습니다.</strong>
              <p>
                Finder에서 P1 폴더를 열고 <b>start-automation.command</b>를 더블클릭해 주세요.
              </p>
            </div>
          ) : companion.session !== "ready" ? (
            <>
              <button
                className="secondary-button"
                type="button"
                disabled={connectionBusy}
                onClick={() => companionRequest("/session/start")}
              >
                전용 Chrome 열기
              </button>
              <button
                className="primary-action"
                type="button"
                disabled={connectionBusy}
                onClick={() => companionRequest("/session/verify")}
              >
                로그인 완료 확인
              </button>
            </>
          ) : (
            <>
              <div className="ready-message">
                <strong>자동 반영 준비가 완료되었습니다.</strong>
                <p>
                  {summary.errors || summary.warnings
                    ? "표시된 오류와 중복을 먼저 해결해 주세요."
                    : `${summary.products}개 상품, ${rows.length}개 행을 실제로 변경할 수 있습니다.`}
                </p>
              </div>
              <button
                className="execute-button"
                type="button"
                disabled={
                  connectionBusy ||
                  !rows.length ||
                  Boolean(summary.errors || summary.warnings) ||
                  companion.job.state === "running"
                }
                onClick={startAutomation}
              >
                {companion.job.state === "running" ? "재고 변경 중…" : "실제 재고 변경 시작"}
              </button>
            </>
          )}
        </div>

        {companion && companion.job.state !== "idle" && (
          <div className={`job-progress ${companion.job.state}`}>
            <div>
              <strong>{companion.job.message}</strong>
              {companion.job.currentProduct && <span>{companion.job.currentProduct}</span>}
            </div>
            <div className="progress-track" aria-label="작업 진행률">
              <i
                style={{
                  width: `${
                    companion.job.total
                      ? Math.round((companion.job.processed / companion.job.total) * 100)
                      : 2
                  }%`,
                }}
              />
            </div>
            <small>
              {companion.job.processed} / {companion.job.total}행
            </small>
          </div>
        )}

        {automationError && (
          <div className="automation-error" role="alert">
            {automationError}
          </div>
        )}
      </section>

      <section className="connection-note" id="guide">
        <div className="lock-icon" aria-hidden="true"><span>●</span></div>
        <div>
          <span className="step-label">안전 원칙</span>
          <h2>로그인은 사람이, 반복 작업은 연결 프로그램이</h2>
          <p>
            비밀번호는 StockFlow가 수집하지 않습니다. 사용자가 직접 로그인한 뒤에만 자동화가
            시작되며, 오류나 중복이 있는 파일은 실행 버튼이 잠깁니다.
          </p>
        </div>
        <a href={adminUrl} target="_blank" rel="noreferrer">
          관리자 페이지 <span aria-hidden="true">↗</span>
        </a>
      </section>

      <footer>
        <div className="brand footer-brand">
          <span className="brand-mark" aria-hidden="true">S</span>
          <span>
            <strong>StockFlow</strong>
            <small>재고 변경 작업실</small>
          </span>
        </div>
        <p>파일은 브라우저 안에서만 처리되며 서버에 저장되지 않습니다.</p>
      </footer>
    </main>
  );
}
