"use client";

import { ChangeEvent, DragEvent, useMemo, useRef, useState } from "react";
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

const requiredColumns = ["상품명", "수량"];
const adminUrl = "https://pastelclay.com/admin/goods/catalog";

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
      기존값: "",
      수정값: "",
      처리결과:
        row.status === "error"
          ? `검토 오류: ${row.message}`
          : row.status === "warning"
            ? `확인 필요: ${row.message}`
            : "검토 완료 · 실행 전",
      작업선택_상품명: row.cleanProduct,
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
            <a className="primary-button" href={adminUrl} target="_blank" rel="noreferrer">
              퍼스트몰에서 작업 계속하기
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
                      <span className={`status-pill ${row.status}`}>
                        {row.status === "ready"
                          ? "검토 완료"
                          : row.status === "warning"
                            ? "확인 필요"
                            : "오류"}
                      </span>
                      {row.status !== "ready" && <small className="row-message">{row.message}</small>}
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

      <section className="connection-note" id="guide">
        <div className="lock-icon" aria-hidden="true">
          <span>●</span>
        </div>
        <div>
          <span className="step-label">퍼스트몰 연결 안내</span>
          <h2>지금 버전은 실행 전 검토에 집중합니다</h2>
          <p>
            웹 보안상 이 페이지가 로그인된 퍼스트몰 관리자 화면을 직접 조작할 수는 없습니다.
            실제 자동 반영을 위해서는 퍼스트몰 공식 API 또는 회사 컴퓨터에서 실행되는 전용
            연결 프로그램이 한 번 더 필요합니다.
          </p>
        </div>
        <a href={adminUrl} target="_blank" rel="noreferrer">
          관리자 페이지 열기 <span aria-hidden="true">↗</span>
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
