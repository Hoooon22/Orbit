import Table, { TableView } from "@tiptap/extension-table";
import type { MarkdownSerializerState } from "@tiptap/pm/markdown";
import type { Node as PMNode } from "@tiptap/pm/model";
import type { Transaction } from "@tiptap/pm/state";
import type { EditorView, ViewMutationRecord } from "@tiptap/pm/view";

// 표 확장. 마크다운 표(| a | b |)를 실제 표로 그리고, 크기를 바꿀 수 있게 한다.
// - 열 경계를 끌면 그 열의 너비가(prosemirror-tables의 columnResizing), 표 오른쪽 끝 손잡이를 끌면 표 전체 너비가 바뀐다.
// - 마크다운 표 문법에는 너비가 없으므로, 너비를 바꾼 표는 바로 아래에 주석 한 줄로 남긴다:
//     <!-- colwidths: 120,200,0 -->   (열 순서대로 px, 0은 정하지 않은 열)
//   다른 마크다운 보기에서는 주석이라 보이지 않는다. 읽을 때 이 줄을 표의 열 너비로 되돌리고 본문에서는 뺀다.

const MIN_COL = 40;
const WIDTHS_LINE = /^<!-- colwidths: (\d+(?:,\d+)*) -->$/;
// 복사한 텍스트에서 너비 주석을 뺄 때 쓴다 (다른 앱에 붙이면 글자로 보이므로)
export const WIDTHS_LINES = /^<!-- colwidths: [\d,]+ -->\n?/gm;

export const widthsComment = (widths: number[]) => `<!-- colwidths: ${widths.join(",")} -->`;

export function parseWidthsComment(line: string): number[] | null {
  const m = WIDTHS_LINE.exec(line.trim());
  return m ? m[1].split(",").map(Number) : null;
}

// 표의 열 너비 (첫 행 기준, 정하지 않은 열은 0)
export function columnWidths(table: PMNode): number[] {
  const widths: number[] = [];
  table.firstChild?.forEach((cell) => {
    const span = (cell.attrs.colspan as number) || 1;
    const w = cell.attrs.colwidth as number[] | null;
    for (let i = 0; i < span; i++) widths.push(w?.[i] || 0);
  });
  return widths;
}

// 열 너비의 비율을 지키며 합이 total이 되게 늘이거나 줄인다 (열마다 최소 너비 보장)
export function scaleWidths(widths: number[], total: number): number[] {
  const sum = widths.reduce((a, b) => a + b, 0);
  if (sum <= 0) return widths;
  return widths.map((w) => Math.max(MIN_COL, Math.round((w * total) / sum)));
}

// tablePos에 있는 표의 모든 칸에 열 너비를 적는다 (0은 정하지 않음)
export function setColumnWidths(tr: Transaction, tablePos: number, table: PMNode, widths: number[]): Transaction {
  table.forEach((row, rowOffset) => {
    let col = 0;
    row.forEach((cell, cellOffset) => {
      const span = (cell.attrs.colspan as number) || 1;
      const w = widths.slice(col, col + span);
      tr.setNodeMarkup(tablePos + 1 + rowOffset + 1 + cellOffset, null, {
        ...cell.attrs,
        colwidth: w.some((x) => x > 0) ? w : null,
      });
      col += span;
    });
  });
  return tr;
}

// 표 오른쪽 끝 손잡이를 끄는 동안: 화면의 <col>만 바꿔 보여 주다가, 놓을 때 한 번에 문서에 적는다(되돌리기 한 번)
function startTableResize(event: MouseEvent, view: EditorView, tv: TableView) {
  event.preventDefault();
  const firstRow = tv.table.rows[0];
  if (!firstRow) return;
  const start: number[] = [];
  for (const cell of Array.from(firstRow.cells)) {
    const w = cell.getBoundingClientRect().width / cell.colSpan;
    for (let i = 0; i < cell.colSpan; i++) start.push(w);
  }
  const startTotal = start.reduce((a, b) => a + b, 0);
  const cols = Array.from(tv.colgroup.children) as HTMLElement[];
  let widths: number[] | null = null;

  const onMove = (e: MouseEvent) => {
    widths = scaleWidths(start, startTotal + e.clientX - event.clientX);
    widths.forEach((w, i) => {
      if (cols[i]) cols[i].style.width = `${w}px`;
    });
    tv.table.style.width = `${widths.reduce((a, b) => a + b, 0)}px`;
  };
  const onUp = () => {
    window.removeEventListener("mousemove", onMove);
    window.removeEventListener("mouseup", onUp);
    if (!widths) return;
    const tablePos = view.posAtDOM(tv.contentDOM, 0) - 1;
    const table = view.state.doc.nodeAt(tablePos);
    if (table?.type.name !== "table") return;
    view.dispatch(setColumnWidths(view.state.tr, tablePos, table, widths));
  };
  window.addEventListener("mousemove", onMove);
  window.addEventListener("mouseup", onUp);
}

class SizableTableView extends TableView {
  handle: HTMLDivElement;

  constructor(node: PMNode, cellMinWidth: number, view: EditorView) {
    super(node, cellMinWidth);
    this.handle = document.createElement("div");
    this.handle.className = "table-resize-handle";
    this.handle.contentEditable = "false";
    this.handle.title = "끌어서 표 너비 조절";
    this.handle.addEventListener("mousedown", (e) => startTableResize(e, view, this));
    this.dom.appendChild(this.handle);
  }

  // 손잡이를 누른 것은 편집기가 선택·커서 이동으로 처리하지 않게 한다
  stopEvent(event: Event) {
    return event.target === this.handle;
  }

  ignoreMutation(mutation: ViewMutationRecord) {
    return mutation.target === this.handle || super.ignoreMutation(mutation);
  }
}

// tiptap-markdown의 표 직렬화와 같은 조건: 첫 행만 제목 칸이고, 병합이 없고, 칸마다 블록이 하나
function isMarkdownTable(table: PMNode): boolean {
  let ok = true;
  table.forEach((row, _offset, r) => {
    row.forEach((cell) => {
      const header = cell.type.name === "tableHeader";
      if (header !== (r === 0) || cell.attrs.colspan > 1 || cell.attrs.rowspan > 1 || cell.childCount > 1) {
        ok = false;
      }
    });
  });
  return ok;
}

export const SizableTable = Table.extend({
  addStorage() {
    return {
      markdown: {
        // tiptap-markdown의 기본 표 직렬화에 너비 주석 한 줄을 더한 것
        serialize(state: MarkdownSerializerState & { inTable?: boolean }, node: PMNode) {
          if (!isMarkdownTable(node)) {
            state.write("[table]");
            state.closeBlock(node);
            return;
          }
          state.inTable = true;
          node.forEach((row, _offset, i) => {
            state.write("| ");
            row.forEach((cell, _o, j) => {
              if (j) state.write(" | ");
              const content = cell.firstChild;
              if (content?.textContent.trim()) state.renderInline(content);
            });
            state.write(" |");
            state.ensureNewLine();
            if (!i) {
              state.write(`| ${Array.from({ length: row.childCount }, () => "---").join(" | ")} |`);
              state.ensureNewLine();
            }
          });
          state.closeBlock(node);
          state.inTable = false;
          const widths = columnWidths(node);
          if (widths.some((w) => w > 0)) {
            state.write(widthsComment(widths));
            state.closeBlock(node);
          }
        },
        parse: {
          // 표 바로 아래의 너비 주석 줄(html을 꺼 두어 문단으로 읽힌다)을 칸의 colwidth로 옮기고 지운다
          updateDOM(element: HTMLElement) {
            for (const p of Array.from(element.querySelectorAll("p"))) {
              const widths = parseWidthsComment(p.textContent ?? "");
              const table = p.previousElementSibling;
              if (!widths || table?.tagName !== "TABLE") continue;
              for (const row of Array.from(table.querySelectorAll("tr"))) {
                Array.from(row.children).forEach((cell, i) => {
                  if (widths[i] > 0) cell.setAttribute("colwidth", String(widths[i]));
                });
              }
              p.remove();
            }
          },
        },
      },
    };
  },
}).configure({ resizable: true, View: SizableTableView });
