import { BubbleMenu } from "@tiptap/react";
import type { Editor as TiptapEditor } from "@tiptap/react";
import { columnWidths, setColumnWidths } from "./table";

// 커서가 표 안에 있으면 표 바로 아래에 뜨는 메뉴. 행·열을 늘리고 줄이거나 표를 지운다.
// (글자 선택 메뉴는 선택한 글자 위에 뜨므로 서로 겹치지 않는다)

type Props = { editor: TiptapEditor };

const NEW_COL = 120; // 너비를 정해 둔 표에 새로 넣는 열의 너비

// 커서가 든 표의 위치와 노드
function tableAt(editor: TiptapEditor) {
  const { $from } = editor.state.selection;
  for (let d = $from.depth; d > 0; d--) {
    if ($from.node(d).type.name === "table") return { pos: $from.before(d), node: $from.node(d) };
  }
  return null;
}

export default function TableMenu({ editor }: Props) {
  const inHeader = editor.isActive("tableHeader");

  // 모든 열의 너비를 정해 둔 표는 새 열에도 너비를 줘야 표가 다시 본문 폭으로 늘어나지 않는다
  const addColumn = (side: "addColumnBefore" | "addColumnAfter") => {
    const before = tableAt(editor);
    const fixed = !!before && columnWidths(before.node).every((w) => w > 0);
    const chain = editor.chain().focus();
    chain[side]()
      .command(({ tr }) => {
        const table = before && tr.doc.nodeAt(before.pos);
        if (fixed && table) {
          setColumnWidths(tr, before.pos, table, columnWidths(table).map((w) => w || NEW_COL));
        }
        return true;
      })
      .run();
  };

  const btn = (label: string, title: string, run: () => void, disabled = false) => (
    <button
      key={label}
      className="sel-btn"
      title={title}
      disabled={disabled}
      // mousedown에서 막아야 편집기가 포커스(커서 자리)를 잃지 않는다
      onMouseDown={(e) => e.preventDefault()}
      onClick={run}
    >
      {label}
    </button>
  );

  return (
    <BubbleMenu
      editor={editor}
      pluginKey="tableMenu"
      tippyOptions={{
        maxWidth: "none",
        placement: "bottom-start",
        zIndex: 28, // 글자 선택 메뉴(29)보다 아래
        popperOptions: { strategy: "fixed" },
        getReferenceClientRect: () => {
          const t = tableAt(editor);
          const dom = t && (editor.view.nodeDOM(t.pos) as HTMLElement | null)?.querySelector("table");
          return (dom ?? editor.view.dom).getBoundingClientRect();
        },
      }}
      shouldShow={({ editor }) => editor.isActive("table") && editor.view.hasFocus()}
    >
      <div className="sel-menu table-menu">
        {/* 마크다운 표는 첫 행이 제목 행이어야 해서, 제목 행 위에는 행을 넣지 않고 제목 행은 지우지 않는다 */}
        {btn("위에 행", "위에 행 추가", () => editor.chain().focus().addRowBefore().run(), inHeader)}
        {btn("아래에 행", "아래에 행 추가", () => editor.chain().focus().addRowAfter().run())}
        {btn("왼쪽에 열", "왼쪽에 열 추가", () => addColumn("addColumnBefore"))}
        {btn("오른쪽에 열", "오른쪽에 열 추가", () => addColumn("addColumnAfter"))}
        <span className="sel-sep" />
        {btn("행 삭제", "이 행 삭제", () => editor.chain().focus().deleteRow().run(), inHeader)}
        {btn("열 삭제", "이 열 삭제", () => editor.chain().focus().deleteColumn().run())}
        <span className="sel-sep" />
        {btn("표 삭제", "표 전체 삭제", () => editor.chain().focus().deleteTable().run())}
      </div>
    </BubbleMenu>
  );
}
