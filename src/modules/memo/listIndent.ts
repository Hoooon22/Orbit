import { Fragment } from "@tiptap/pm/model";
import type { Node as PMNode } from "@tiptap/pm/model";
import { TextSelection } from "@tiptap/pm/state";
import type { EditorState, Transaction } from "@tiptap/pm/state";

const isItem = (n: PMNode | null) => n?.type.name === "listItem" || n?.type.name === "taskItem";
const isList = (n: PMNode) => isItem(n.firstChild);

// 목록에서 Tab: 항목을 바로 위 항목의 하위 목록으로 한 단계 넣는다.
// - 커서만 둔(또는 한 줄 안에서만 선택한) Tab은 그 줄만 들어간다. 그 항목에 달려 있던 하위 항목은
//   따라 들어가지 않고 제 깊이에 남아, 들어간 줄의 아래 형제가 된다.
// - 여러 항목을 끌어 선택한 Tab은 선택한 항목이 (각자의 하위 항목째) 모두 같이 들어간다.
// - 목록의 첫 항목은 넣을 위 항목이 없으므로 같은 종류의 새 목록으로 감싼다(노션처럼 글머리째 들여쓰기).
//     - 항목   →   - (빈 상위 항목)
//                    - 항목
//   상위 항목은 CSS로 글머리(할 일은 체크 상자)를 숨겨 안쪽 글머리만 보이고, 마크다운에는 "- - 항목"으로 남는다.
//   Shift+Tab(liftListItem)은 빈 상위 항목을 지우며 그대로 되돌린다.
// 커서가 목록 항목 안이 아니면 null.
export function indentListItems(state: EditorState): Transaction | null {
  const { $from, $to } = state.selection;
  const range = $from.blockRange($to, isList);
  if (!range) return null;
  const list = range.parent;
  let moved: PMNode[] = [];
  for (let i = range.startIndex; i < range.endIndex; i++) moved.push(list.child(i));

  // 한 줄만: 항목의 본문(문단 등)만 옮기고 하위 목록은 떼어 뒤에 붙인다
  let detached: PMNode[] = [];
  if (moved.length === 1 && $from.sameParent($to)) {
    const blocks: PMNode[] = [];
    moved[0].forEach((b) => blocks.push(b));
    const firstList = blocks.findIndex(isList);
    // 본문이 하위 목록보다 앞에 모여 있을 때만 (본문이 없는 감싸기용 항목은 통째로 옮긴다)
    if (firstList > 0 && blocks.slice(firstList).every(isList)) {
      detached = blocks.slice(firstList);
      moved = [moved[0].copy(Fragment.from(blocks.slice(0, firstList)))];
    }
  }

  const prev = range.startIndex > 0 ? list.child(range.startIndex - 1) : null;
  const blocks: PMNode[] = [];
  prev?.forEach((b) => blocks.push(b));
  let inner = 0; // 새 위치에서 옮긴 첫 항목 앞까지의 크기 (상위 항목 안 기준)
  const push = (l: PMNode, first: boolean) => {
    const last = blocks[blocks.length - 1];
    const merge = last && last.type === l.type;
    if (first) {
      inner = blocks.reduce((n, b) => n + b.nodeSize, 0) + (merge ? -1 : 1);
    }
    if (merge) blocks[blocks.length - 1] = last.copy(last.content.append(l.content));
    else blocks.push(l);
  };
  push(list.type.create(null, moved), true);
  for (const l of detached) push(l, false);

  const parent = prev ? prev.copy(Fragment.from(blocks)) : moved[0].type.create(null, blocks);
  const from = range.start - (prev ? prev.nodeSize : 0);
  const tr = state.tr.replaceWith(from, range.end, parent);
  if (state.selection instanceof TextSelection) {
    // 옮긴 항목 안의 위치는 모두 같은 만큼 밀린다
    const delta = from + 1 + inner - range.start;
    tr.setSelection(
      TextSelection.create(tr.doc, state.selection.anchor + delta, state.selection.head + delta),
    );
  }
  return tr;
}
