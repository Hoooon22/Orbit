import { describe, expect, it } from "vitest";
import { getSchema } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import ListItem from "@tiptap/extension-list-item";
import TaskList from "@tiptap/extension-task-list";
import TaskItem from "@tiptap/extension-task-item";
import { EditorState, TextSelection } from "@tiptap/pm/state";
import { liftListItem } from "@tiptap/pm/schema-list";
import type { Node as PMNode } from "@tiptap/pm/model";
import { indentListItems } from "./listIndent";

// Editor.tsx와 같은 스키마: 목록 항목이 문단 없이 목록으로 시작할 수 있다
const schema = getSchema([
  StarterKit.configure({ listItem: false }),
  ListItem.extend({ content: "block+" }),
  TaskList,
  TaskItem.extend({ content: "block+" }),
]);

const para = (text: string) => schema.nodes.paragraph.create(null, schema.text(text));
// 항목: 본문 한 줄과 (있으면) 하위 블록들
const item = (text: string, ...more: PMNode[]) => schema.nodes.listItem.create(null, [para(text), ...more]);
const ul = (...items: PMNode[]) => schema.nodes.bulletList.create(null, items);
const bullets = (...texts: string[]) => ul(...texts.map((t) => item(t)));
const docOf = (...blocks: PMNode[]) => schema.nodes.doc.create(null, blocks);
const stateAt = (doc: PMNode, anchor: number, head = anchor) =>
  EditorState.create({ doc, selection: TextSelection.create(doc, anchor, head) });
// 문서에서 그 글자가 시작하는 위치
const posOf = (doc: PMNode, text: string) => {
  let found = -1;
  doc.descendants((node, pos) => {
    if (node.isText && node.text === text) found = pos;
  });
  return found;
};

describe("indentListItems", () => {
  it("첫 항목이 빈 상위 항목 아래의 안쪽 항목이 되고 나머지 항목은 그대로", () => {
    const doc = docOf(bullets("하나", "둘"));
    // doc > bulletList(1) > listItem(2) > paragraph(3) > "하나": "하" 뒤는 pos 4
    const tr = indentListItems(stateAt(doc, 4));
    expect(tr).not.toBeNull();
    const out = tr!.doc;
    expect(out.check()).toBeUndefined(); // 스키마에 맞는 문서
    expect(out.toJSON()).toEqual(
      docOf(ul(schema.nodes.listItem.create(null, bullets("하나")), item("둘"))).toJSON(),
    );
    // 커서는 여전히 "하" 뒤
    expect(tr!.selection.$from.parent.textContent).toBe("하나");
    expect(tr!.selection.$from.parentOffset).toBe(1);
  });

  it("번호 목록은 번호 목록으로 감싼다", () => {
    const doc = docOf(schema.nodes.orderedList.create(null, [item("첫째")]));
    const out = indentListItems(stateAt(doc, 3))!.doc;
    expect(out.firstChild!.firstChild!.firstChild!.type.name).toBe("orderedList");
  });

  it("Shift+Tab(liftListItem)으로 되돌리면 원래 목록으로 돌아온다", () => {
    const doc = docOf(bullets("하나", "둘"));
    let state = stateAt(doc, 4);
    state = state.apply(indentListItems(state)!);
    const lifted = liftListItem(schema.nodes.listItem)(state, (tr) => (state = state.apply(tr)));
    expect(lifted).toBe(true);
    expect(state.doc.toJSON()).toEqual(doc.toJSON());
  });

  it("할 일 목록도 할 일 항목으로 감싼다", () => {
    const task = schema.nodes.taskItem.create({ checked: false }, para("일"));
    const doc = docOf(schema.nodes.taskList.create(null, [task]));
    const out = indentListItems(stateAt(doc, 3))!.doc;
    expect(out.check()).toBeUndefined();
    expect(out.firstChild!.firstChild!.type.name).toBe("taskItem");
    expect(out.firstChild!.firstChild!.firstChild!.type.name).toBe("taskList");
  });

  it("목록 밖에서는 아무것도 하지 않는다", () => {
    expect(indentListItems(stateAt(docOf(para("문단")), 2))).toBeNull();
  });

  it("둘째 항목은 위 항목의 하위 목록으로 들어간다", () => {
    const doc = docOf(bullets("하나", "둘", "셋"));
    const tr = indentListItems(stateAt(doc, posOf(doc, "둘") + 1))!;
    expect(tr.doc.check()).toBeUndefined();
    expect(tr.doc.toJSON()).toEqual(docOf(ul(item("하나", bullets("둘")), item("셋"))).toJSON());
    expect(tr.selection.$from.parent.textContent).toBe("둘");
    expect(tr.selection.$from.parentOffset).toBe(1);
  });

  it("한 줄만 Tab하면 하위 항목은 따라 들어가지 않고 제 깊이에 남는다", () => {
    // - 위 / - 부모 > (- 자식1, - 자식2)
    const doc = docOf(ul(item("위"), item("부모", bullets("자식1", "자식2"))));
    const tr = indentListItems(stateAt(doc, posOf(doc, "부모") + 2))!;
    expect(tr.doc.check()).toBeUndefined();
    // - 위 > (- 부모, - 자식1, - 자식2): 자식은 여전히 두 번째 깊이
    expect(tr.doc.toJSON()).toEqual(docOf(ul(item("위", bullets("부모", "자식1", "자식2")))).toJSON());
    expect(tr.selection.$from.parent.textContent).toBe("부모");
    expect(tr.selection.$from.parentOffset).toBe(2);
  });

  it("위 항목에 이미 하위 목록이 있으면 그 끝에 이어 붙는다", () => {
    const doc = docOf(ul(item("위", bullets("기존")), item("부모", bullets("자식"))));
    const tr = indentListItems(stateAt(doc, posOf(doc, "부모")))!;
    expect(tr.doc.toJSON()).toEqual(docOf(ul(item("위", bullets("기존", "부모", "자식")))).toJSON());
    expect(tr.selection.$from.parent.textContent).toBe("부모");
    expect(tr.selection.$from.parentOffset).toBe(0);
  });

  it("첫 항목 한 줄만 Tab해도 하위 항목은 제 깊이에 남는다", () => {
    const doc = docOf(ul(item("부모", bullets("자식"))));
    const tr = indentListItems(stateAt(doc, posOf(doc, "부모")))!;
    expect(tr.doc.check()).toBeUndefined();
    expect(tr.doc.toJSON()).toEqual(
      docOf(ul(schema.nodes.listItem.create(null, bullets("부모", "자식")))).toJSON(),
    );
    expect(tr.selection.$from.parent.textContent).toBe("부모");
  });

  it("여러 항목을 끌어 선택하면 하위 항목째 모두 같이 들어간다", () => {
    const doc = docOf(ul(item("위"), item("가", bullets("가-1")), item("나"), item("아래")));
    const tr = indentListItems(stateAt(doc, posOf(doc, "가") + 1, posOf(doc, "나") + 1))!;
    expect(tr.doc.check()).toBeUndefined();
    expect(tr.doc.toJSON()).toEqual(
      docOf(ul(item("위", ul(item("가", bullets("가-1")), item("나"))), item("아래"))).toJSON(),
    );
    expect(tr.selection.$from.parent.textContent).toBe("가");
    expect(tr.selection.$to.parent.textContent).toBe("나");
  });

  it("첫 항목부터 여러 항목을 선택하면 선택한 항목이 모두 감싸진다", () => {
    const doc = docOf(bullets("하나", "둘", "셋"));
    const tr = indentListItems(stateAt(doc, posOf(doc, "하나"), posOf(doc, "둘") + 1))!;
    expect(tr.doc.toJSON()).toEqual(
      docOf(ul(schema.nodes.listItem.create(null, bullets("하나", "둘")), item("셋"))).toJSON(),
    );
  });

  it("부모와 그 하위 항목에 걸쳐 선택하면 부모가 하위 항목째 들어간다", () => {
    const doc = docOf(ul(item("위"), item("부모", bullets("자식"))));
    const tr = indentListItems(stateAt(doc, posOf(doc, "부모"), posOf(doc, "자식") + 1))!;
    expect(tr.doc.toJSON()).toEqual(docOf(ul(item("위", ul(item("부모", bullets("자식")))))).toJSON());
  });
});
