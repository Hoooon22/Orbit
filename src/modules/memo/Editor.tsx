import { useEffect, useMemo, useRef, useState } from "react";
import { convertFileSrc } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { openUrl } from "@tauri-apps/plugin-opener";
import { Extension, InputRule, mergeAttributes } from "@tiptap/core";
import { EditorContent, useEditor } from "@tiptap/react";
import type { Editor as TiptapEditor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import Link from "@tiptap/extension-link";
import ListItem from "@tiptap/extension-list-item";
import OrderedList from "@tiptap/extension-ordered-list";
import Image from "@tiptap/extension-image";
import Paragraph from "@tiptap/extension-paragraph";
import Placeholder from "@tiptap/extension-placeholder";
import TableRow from "@tiptap/extension-table-row";
import TableHeader from "@tiptap/extension-table-header";
import TableCell from "@tiptap/extension-table-cell";
import TaskList from "@tiptap/extension-task-list";
import TaskItem from "@tiptap/extension-task-item";
import { Markdown } from "tiptap-markdown";
import type { MarkdownSerializerState } from "@tiptap/pm/markdown";
import type { Node as PMNode } from "@tiptap/pm/model";
import { NodeSelection, Plugin, TextSelection } from "@tiptap/pm/state";
import {
  appendQuickMemo,
  captureSaveImage,
  captureStart,
  createSubpage,
  dataRoot,
  listTree,
  noteTimes,
  QUICK_MEMO,
  readNote,
  saveImage,
  saveQuickMemo,
  searchNotes,
  writeNote,
} from "../../shared/api";
import type { CaptureDone, NoteTimes, SearchHit, TreeNode } from "../../shared/api";
import { fullTime, relativeTime, todayStr } from "../../shared/dates";
import { useSettings } from "../../shared/stores/settings";
import { indentListItems } from "./listIndent";
import { openEditors } from "./openEditors";
import { linkQuery, SlashKeys, slashQuery } from "./slash";
import type { SlashKey, SlashRange } from "./slash";
import { filterSlashItems } from "./slashItems";
import type { SlashId } from "./slashItems";
import SlashMenu from "./SlashMenu";
import type { MenuItem } from "./SlashMenu";
import { noteName } from "./flatten";
import { matchNotes, recentNotes } from "../palette/match";
import SelectionMenu from "./SelectionMenu";
import { useMemoStore } from "./store";
import { Subpage } from "./subpage";
import { SizableTable, WIDTHS_LINES } from "./table";
import TableMenu from "./TableMenu";
import { loadView, saveView } from "./viewState";

type SaveState = "idle" | "saving" | "saved" | "error";

// 지금 보던 자리(커서·스크롤)를 남긴다. 메모를 옮길 때와 앱을 끌 때 부른다.
function rememberView(path: string, editor: TiptapEditor | null, body: HTMLElement | null) {
  if (!editor || !body) return;
  saveView(path, { pos: editor.state.selection.from, top: body.scrollTop });
}

const SAVE_LABEL: Record<SaveState, string> = {
  idle: "",
  saving: "저장 중…",
  saved: "저장됨",
  error: "저장 실패",
};

const FONT_MIN = 10;
const FONT_MAX = 32;
const FONT_DEFAULT = 14;

// 헤더의 "캡처"로 시작한 캡처가 끝나면 그림을 넣을 메모. 단축키·런처로 찍은 캡처는 여기 없으므로
// 클립보드에만 올라가고 메모에는 들어가지 않는다 (편집기가 여럿이라 모듈 전역으로 하나만).
let captureTarget: string | null = null;

// 본문 글자 크기는 설정 파일에 두어 모든 편집기(분할 창 포함)가 같은 값을 쓴다
function setFontSize(next: number) {
  useSettings.getState().update({ fontSize: Math.min(FONT_MAX, Math.max(FONT_MIN, next)) });
}

// 마크다운은 빈 문단을 표현할 수 없어 그냥 두면 저장→다시 읽기에서 빈 줄이 사라진다.
// 빈 문단을 &nbsp;로 저장하고, 읽을 때 &nbsp;만 있는 문단을 빈 문단으로 되돌린다.
const KeepEmptyLineParagraph = Paragraph.extend({
  addStorage() {
    return {
      markdown: {
        serialize(state: MarkdownSerializerState, node: PMNode) {
          if (node.childCount === 0) {
            state.write("&nbsp;");
          } else {
            state.renderInline(node);
          }
          state.closeBlock(node);
        },
        parse: {
          updateDOM(element: HTMLElement) {
            for (const p of element.querySelectorAll("p")) {
              if (p.textContent === "\u00A0") p.textContent = "";
            }
          },
        },
      },
    };
  },
});

// 복사할 때 일반 텍스트 클립보드에도 마크다운을 올린다. 그래야 제목의 "# " 같은 서식이
// 클립보드 기록이나 다른 앱을 거쳐 다시 붙여도 살아난다(붙여넣기는 transformPastedText가 마크다운으로 읽음).
// 빈 줄 보존용 &nbsp; 줄은 다른 앱에서 글자로 보이므로 빈 줄로 바꾸고, 표 너비 주석 줄은 뺀다.
const CopyAsMarkdown = Extension.create({
  name: "copyAsMarkdown",
  addProseMirrorPlugins() {
    return [
      new Plugin({
        props: {
          clipboardTextSerializer: (slice) =>
            (this.editor.storage.markdown.serializer.serialize(slice.content) as string)
              .replace(/^&nbsp;$/gm, "")
              .replace(WIDTHS_LINES, ""),
        },
      }),
    ];
  },
});

// 목록·표 밖의 일반 문단에서도 Tab으로 들여쓸 수 있게 한다.
// 진짜 탭 문자는 줄 앞에 오면 마크다운이 코드 블록으로 읽어 버리므로,
// 다시 열어도 그대로 남는 줄바꿈 없는 공백(NBSP)을 넣는다.
// 목록 안의 Tab은 기본 동작(하위 항목까지 같이 들어감) 대신 listIndent.ts가 맡는다: 한 줄만 두면 그 줄만,
// 여러 줄을 끌어 선택하면 같이 들어간다. 그래서 목록 확장보다 priority가 높고, 표 칸 이동은 표 확장에 넘긴다.
const TAB_INDENT = "\u00A0".repeat(4);

// 기본 listItem은 "paragraph block*"라 문단 없이 목록만 든 항목(위 감싸기 결과, 마크다운 "- - 항목")을 담을 수 없다.
const NestableListItem = ListItem.extend({ content: "block+" });
// 할 일 목록("- [ ] 항목")도 같은 이유로. 체크 상자만 있고 목록으로 시작하는 상위 항목은 CSS가 상자를 숨긴다.
const NestableTaskItem = TaskItem.extend({ content: "block+" }).configure({ nested: true });

// tiptap-markdown은 bulletList·orderedList에만 "tight"(항목 사이 빈 줄 없음) 속성을 붙여, 할 일 목록은
// 저장할 때 항목마다 빈 줄이 끼었다. 같은 속성을 taskList에도 붙인다 (마크다운에 <p>가 없으면 tight).
const TightTaskList = Extension.create({
  name: "tightTaskList",
  addGlobalAttributes() {
    return [
      {
        types: ["taskList"],
        attributes: {
          tight: {
            default: true,
            parseHTML: (el) => el.getAttribute("data-tight") === "true" || !el.querySelector("p"),
            renderHTML: (attrs) => ({ "data-tight": attrs.tight ? "true" : null }),
          },
        },
      },
    ];
  },
});

// 위처럼 항목이 제목도 담을 수 있게 되면서, 제목 안에서 "1. "을 치면 제목째 번호 목록으로 감싸져
// "1."이 제목 글자에서 빠진다. 제목 안에서는 번호 목록 입력 규칙을 끈다.
const HeadingSafeOrderedList = OrderedList.extend({
  addInputRules() {
    return (this.parent?.() ?? []).map(
      (rule) =>
        new InputRule({
          find: rule.find,
          handler: (props) =>
            props.state.selection.$from.parent.type.name === "heading" ? null : rule.handler(props),
        }),
    );
  },
});

const TabIndent = Extension.create({
  name: "tabIndent",
  priority: 150,
  addKeyboardShortcuts() {
    // 코드 블록 안은 마크다운이 펜스로 감싸 그대로 보존하므로 진짜 탭을 넣는다
    const indentOf = (block: PMNode) => (block.type.name === "codeBlock" ? "\t" : TAB_INDENT);
    return {
      Tab: () => {
        const { state, view } = this.editor;
        const listTr = indentListItems(state);
        if (listTr) {
          view.dispatch(listTr.scrollIntoView());
          return true;
        }
        if (this.editor.isActive("table")) return false;
        // insertContent는 tiptap-markdown이 가로채 HTML로 바꾸는데,
        // 순수 텍스트를 넣을 때 TipTap이 그 HTML 문자열을 그대로 써서 NBSP가 "&nbsp;" 글자로 박힌다.
        // 트랜잭션으로 문자를 있는 그대로 넣는다.
        const { $from, $to, from, to } = state.selection;
        const tr = state.tr;
        if ($from.sameParent($to)) {
          tr.insertText(indentOf($from.parent));
        } else {
          // 여러 줄을 끌어 선택했으면 선택한 줄마다 앞에 들여쓰기를 넣는다 (목록·표 안은 건너뜀)
          const starts: [number, string][] = [];
          state.doc.nodesBetween(from, to, (node, pos) => {
            if (node.type.name === "table" || node.type.name.endsWith("List")) return false;
            if (node.isTextblock) starts.push([pos + 1, indentOf(node)]);
            return !node.isTextblock;
          });
          for (const [pos, text] of starts.reverse()) tr.insertText(text, pos);
        }
        view.dispatch(tr.scrollIntoView());
        return true;
      },
    };
  },
});

// 노트 루트 절대 경로 (붙여넣은 이미지 표시용). 앱 시작 시 미리 받아 둔다.
let notesRootAbs = "";
void (async () => {
  notesRootAbs = await dataRoot();
})().catch(() => {});

// 마크다운에는 ".assets/img-1.png" 같은 상대 경로를 저장하고,
// 화면에 그릴 때만 asset 프로토콜 절대 주소로 바꾼다.
function displaySrc(src: string): string {
  if (!src || /^[a-z][a-z0-9+.-]*:/i.test(src)) return src; // http:, data: 등은 그대로
  if (!notesRootAbs) return src;
  return convertFileSrc(`${notesRootAbs}/${src}`);
}

const LocalImage = Image.extend({
  renderHTML({ HTMLAttributes }) {
    return [
      "img",
      mergeAttributes(this.options.HTMLAttributes, HTMLAttributes, {
        src: displaySrc(HTMLAttributes.src as string),
      }),
    ];
  },
});

// 클립보드 MIME 타입 → 저장 확장자
const IMAGE_EXT: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
  "image/bmp": "bmp",
  "image/svg+xml": "svg",
};

type Props = {
  path: string;
  onRename: (newName: string) => Promise<boolean>;
  isFavorite: boolean;
  onToggleFavorite: () => void;
  onClose?: () => void; // 분할 창일 때만 전달됨 (헤더에 닫기 버튼 표시)
  compact?: boolean; // 오브 패널용: 헤더 없이 본문만 (저장 표시는 본문 위 작은 라벨)
  // 다른 메모를 열 수 있는 화면(메모 화면)에서만 전달됨. 하위 페이지 블록 클릭과 "/페이지"가 쓴다
  onOpenNote?: (path: string) => void;
  ancestors?: { path: string; name: string }[]; // 이 메모가 하위 페이지일 때 위 페이지들 (헤더 경로 표시)
};

type TreeOpt = { path: string; name: string; depth: number; isDir: boolean };

// 트리를 화면 순서 그대로 한 줄씩 펼친다 (폴더 선택은 isDir만 걸러 쓴다)
function flattenTree(nodes: TreeNode[], depth = 0, out: TreeOpt[] = []): TreeOpt[] {
  for (const n of nodes) {
    out.push({ path: n.path, name: n.name, depth, isDir: n.isDir });
    if (n.children) flattenTree(n.children, depth + 1, out);
  }
  return out;
}

const folderOf = (path: string) => (path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "");

// 메모를 고르는 목록(“[[” 링크, 이어서 붙이기)에 쓸 후보. 질의가 비면 최근에 고친 메모, 있으면 제목으로 찾는다.
// id는 링크에 쓰는 확장자 없는 경로.
function noteChoices(tree: TreeNode[], query: string, except: string): MenuItem[] {
  const found = query.trim() ? matchNotes(tree, query, 9) : recentNotes(tree, 9);
  return found
    // 이름에 대괄호가 든 메모는 [[경로]] 문법으로 적을 수 없어 후보에서 뺀다
    .filter((n) => n.path !== except && !/[[\]]/.test(n.path))
    .slice(0, 8)
    .map((n) => ({
      id: n.path.replace(/\.md$/i, ""),
      label: noteName(n.path),
      hint: folderOf(n.path),
      icon: "↗",
    }));
}

type Heading = { level: number; text: string; pos: number };

export default function Editor({
  path,
  onRename,
  isFavorite,
  onToggleFavorite,
  onClose,
  compact,
  onOpenNote,
  ancestors,
}: Props) {
  const [saveState, setSaveState] = useState<SaveState>("idle");
  const [times, setTimes] = useState<NoteTimes | null>(null); // 만든 시각·수정 시각 (헤더 표시)
  const [titleDraft, setTitleDraft] = useState("");
  const [savePop, setSavePop] = useState(false);
  const [saveFolders, setSaveFolders] = useState<TreeOpt[]>([]);
  const [saveDir, setSaveDir] = useState("");
  const [saveName, setSaveName] = useState("");
  const [saveErr, setSaveErr] = useState<string | null>(null);
  const [appendPop, setAppendPop] = useState(false);
  const [appendTree, setAppendTree] = useState<TreeNode[]>([]);
  const [appendQuery, setAppendQuery] = useState("");
  const [appendIndex, setAppendIndex] = useState(0);
  const [outline, setOutline] = useState<Heading[] | null>(null); // 목차 팝오버 (null이면 닫힘)
  const [backlinks, setBacklinks] = useState<SearchHit[]>([]); // 이 메모를 [[링크]]로 가리키는 메모
  // 버튼을 누른 순간 본문에서 끌어 놓은 범위. null이면 빠른 메모 전체를 옮긴다.
  const [moveSel, setMoveSel] = useState<{ from: number; to: number } | null>(null);
  const fontSize = useSettings((s) => s.settings.fontSize);
  const memoTheme = useSettings((s) => s.settings.memoTheme);
  const timer = useRef<number | undefined>(undefined);
  const pending = useRef<{ path: string; content: string } | null>(null);
  const cancelTitle = useRef(false);
  const bodyRef = useRef<HTMLDivElement>(null);
  const pathRef = useRef(path);
  const contentRef = useRef("");
  const onOpenNoteRef = useRef(onOpenNote);
  onOpenNoteRef.current = onOpenNote;

  // "/" 메뉴. 편집기 확장(키 처리)은 한 번만 만들어지므로 최신 상태는 ref로 본다
  // 같은 메뉴를 "[[" 메모 링크 고르기에도 쓴다 (menuKind). 링크는 다른 메모를 열 수 있는 화면에서만.
  const [slash, setSlash] = useState<SlashRange | null>(null);
  const [menuKind, setMenuKind] = useState<"slash" | "link">("slash");
  const [slashIndex, setSlashIndex] = useState(0);
  const tree = useMemoStore((s) => s.tree);
  const menuItems = (kind: "slash" | "link", query: string): MenuItem[] =>
    kind === "slash" ? filterSlashItems(query) : noteChoices(useMemoStore.getState().tree, query, pathRef.current);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- tree가 바뀌면 링크 후보도 다시 계산
  const slashItems = useMemo(() => (slash ? menuItems(menuKind, slash.query) : []), [slash, menuKind, tree]);
  const slashRef = useRef({ range: slash, kind: menuKind, items: slashItems, index: slashIndex });
  slashRef.current = { range: slash, kind: menuKind, items: slashItems, index: slashIndex };
  const slashDismissed = useRef<number | null>(null); // Esc로 닫은 "/" 자리. 거기서 다시 열지 않는다
  const editorRef = useRef<TiptapEditor | null>(null);

  const syncSlash = (state: TiptapEditor["state"]) => {
    let kind: "slash" | "link" = "slash";
    let r = slashQuery(state);
    if (!r && onOpenNoteRef.current) {
      r = linkQuery(state);
      kind = "link";
    }
    if (!r || slashDismissed.current === r.from || menuItems(kind, r.query).length === 0) {
      if (!r) slashDismissed.current = null;
      if (slashRef.current.range) setSlash(null);
      return;
    }
    if (slashRef.current.range?.from !== r.from) setSlashIndex(0);
    setMenuKind(kind);
    setSlash(r);
  };

  const runSlash = (picked: string) => {
    const ed = editorRef.current;
    const { range: r, kind } = slashRef.current;
    if (!ed || !r) return;
    setSlash(null);
    const chain = ed.chain().focus().deleteRange({ from: r.from, to: r.to });
    if (kind === "link") {
      // 고른 메모로 가는 링크 블록. 하위 페이지와 같은 [[경로]] 한 줄로 저장되고, 이름이 바뀌면 Rust가 따라 고친다
      chain
        .insertContent({ type: "subpage", attrs: { path: picked } })
        // 넣은 블록이 선택된 채로 남으면 다음 글자가 링크를 지워 버린다. 커서를 그 아래 줄로 옮긴다(없으면 만든다)
        .command(({ tr }) => {
          const sel = tr.selection;
          if (!(sel instanceof NodeSelection)) return true;
          if (!tr.doc.nodeAt(sel.to)?.isTextblock) tr.insert(sel.to, tr.doc.type.schema.nodes.paragraph.create());
          tr.setSelection(TextSelection.create(tr.doc, sel.to + 1));
          return true;
        })
        .run();
      return;
    }
    const id = picked as SlashId;
    if (id === "text") chain.setParagraph().run();
    else if (id === "h1") chain.setHeading({ level: 1 }).run();
    else if (id === "h2") chain.setHeading({ level: 2 }).run();
    else if (id === "h3") chain.setHeading({ level: 3 }).run();
    else if (id === "bullet") chain.toggleBulletList().run();
    else if (id === "number") chain.toggleOrderedList().run();
    else if (id === "todo") chain.toggleTaskList().run();
    else if (id === "quote") chain.toggleBlockquote().run();
    else if (id === "divider") chain.setHorizontalRule().run();
    else if (id === "code") chain.toggleCodeBlock().run();
    else if (id === "table") chain.insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run();
    else if (id === "page") {
      // 하위 페이지: 파일을 만들고 본문에 📄 블록을 넣은 뒤 그 페이지로 들어간다 (노션처럼)
      chain.run();
      createSubpage(pathRef.current)
        .then((rel) => {
          ed.chain()
            .focus()
            .insertContent({ type: "subpage", attrs: { path: rel.replace(/\.md$/i, "") } })
            .run();
          void useMemoStore.getState().refreshTree(); // 파일 워처보다 먼저 트리에 새 페이지를 보인다
          onOpenNoteRef.current?.(rel);
        })
        .catch(() => setSaveState("error"));
    }
  };

  const onSlashKey = (key: SlashKey): boolean => {
    const { range, items, index } = slashRef.current;
    if (!range || items.length === 0) return false;
    if (key === "escape") {
      slashDismissed.current = range.from;
      setSlash(null);
    } else if (key === "up") setSlashIndex((i) => (i - 1 + items.length) % items.length);
    else if (key === "down") setSlashIndex((i) => (i + 1) % items.length);
    else runSlash(items[Math.min(index, items.length - 1)].id); // 화면에 강조된 줄과 같은 항목
    return true;
  };
  const onSlashKeyRef = useRef(onSlashKey);
  onSlashKeyRef.current = onSlashKey;

  // 저장이 끝나면 헤더의 수정 시각도 바로 따라가게 한다
  const markSaved = () => {
    setSaveState("saved");
    setTimes((t) => ({ created: t?.created, modified: Date.now() }));
  };

  const isQuickMemo = path === QUICK_MEMO;
  const title = isQuickMemo ? "빠른 메모" : (path.split("/").pop() ?? path).replace(/\.md$/i, "");

  // 노션처럼 서식이 즉시 반영되는 WYSIWYG 편집기.
  // 파일은 계속 마크다운으로 저장한다(getMarkdown 직렬화).
  const editor = useEditor({
    extensions: [
      StarterKit.configure({ paragraph: false, listItem: false, orderedList: false }),
      KeepEmptyLineParagraph,
      NestableListItem,
      HeadingSafeOrderedList,
      Link.configure({ openOnClick: false }),
      LocalImage,
      Placeholder.configure({ placeholder: "메모를 입력하세요…" }),
      // 마크다운 표(| a | b |)를 실제 표로 그린다. 저장할 때는 tiptap-markdown이 다시 표 문법으로 직렬화.
      // 열 경계·표 오른쪽 끝을 끌어 너비를 바꿀 수 있고, 너비는 표 아래 주석 줄로 파일에 남는다(table.ts).
      SizableTable,
      TableRow,
      TableHeader,
      TableCell,
      TaskList,
      NestableTaskItem,
      TightTaskList,
      Subpage,
      SlashKeys.configure({ handler: (key) => onSlashKeyRef.current(key) }),
      Markdown.configure({ html: false, transformPastedText: true }),
      CopyAsMarkdown,
      TabIndent,
    ],
    editorProps: {
      attributes: { spellcheck: "false" }, // 오타 빨간 밑줄 비활성화
      handleDOMEvents: {
        // 하위 페이지 블록은 클릭으로 열고(새 탭), 링크는 Ctrl(맥은 Cmd)+클릭으로 기본 브라우저에서 연다
        click: (_view, event) => {
          const sub = subpageAt(event);
          if (sub) {
            event.preventDefault();
            onOpenNoteRef.current?.(sub);
            return true;
          }
          if (!event.ctrlKey && !event.metaKey) return false;
          const href = (event.target as HTMLElement | null)
            ?.closest("a")
            ?.getAttribute("href");
          if (!href) return false;
          event.preventDefault();
          void openUrl(href).catch(() => {});
          return true;
        },
      },
      // 클립보드 이미지 붙여넣기: 파일로 저장하고 그 자리에 이미지 노드 삽입
      handlePaste: (view, event) => {
        const item = Array.from(event.clipboardData?.items ?? []).find((i) =>
          i.type.startsWith("image/"),
        );
        const file = item?.getAsFile();
        if (!file) {
          // URL만 붙여넣으면 바로 링크로 만든다(선택 영역이 있을 때는 Link 확장이 처리).
          const text = event.clipboardData?.getData("text/plain")?.trim() ?? "";
          if (!view.state.selection.empty || !/^https?:\/\/\S+$/.test(text)) return false;
          event.preventDefault();
          const { schema, tr } = view.state;
          const link = schema.text(text, [schema.marks.link.create({ href: text })]);
          view.dispatch(
            tr
              .replaceSelectionWith(link, false)
              .removeStoredMark(schema.marks.link)
              .setMeta("preventAutolink", true),
          );
          return true;
        }
        event.preventDefault();
        void (async () => {
          try {
            const bytes = Array.from(new Uint8Array(await file.arrayBuffer()));
            const rel = await saveImage(bytes, IMAGE_EXT[file.type] ?? "png");
            const node = view.state.schema.nodes.image.create({ src: rel });
            view.dispatch(view.state.tr.replaceSelectionWith(node));
          } catch {
            setSaveState("error");
          }
        })();
        return true;
      },
    },
    onSelectionUpdate: ({ editor }) => {
      // 커서가 "/질의" 밖으로 나가면 메뉴를 닫는다 (열기는 입력할 때만)
      const open = slashRef.current;
      if (!open.range) return;
      const r = open.kind === "slash" ? slashQuery(editor.state) : linkQuery(editor.state);
      if (!r || r.from !== open.range.from) setSlash(null);
    },
    onUpdate: ({ editor }) => {
      syncSlash(editor.state);
      const md: string = editor.storage.markdown.getMarkdown();
      contentRef.current = md;
      pending.current = { path: pathRef.current, content: md };
      setSaveState("saving");
      if (timer.current !== undefined) window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => {
        timer.current = undefined;
        const p = pending.current;
        pending.current = null;
        if (!p) return;
        writeNote(p.path, p.content)
          .then(markSaved)
          .catch(() => setSaveState("error"));
      }, 500);
    },
  });

  editorRef.current = editor;

  // 검색 모달이 이 메모 본문을 바로 찾을 수 있게 편집기를 등록해 둔다
  useEffect(() => {
    if (!editor) return;
    openEditors.set(path, editor);
    return () => {
      if (openEditors.get(path) === editor) openEditors.delete(path);
    };
  }, [path, editor]);

  useEffect(() => {
    pathRef.current = path;
    if (!editor) return;
    let stale = false; // 빠른 노트 전환 시 늦게 도착한 응답이 화면을 덮지 않도록
    const body = bodyRef.current; // 본문 스크롤 칸. 메모가 바뀌어도 같은 div라 여기서 잡아 둔다
    setSaveState("idle");
    setTimes(null);
    setSlash(null);
    noteTimes(path)
      .then((t) => {
        if (!stale) setTimes(t);
      })
      .catch(() => {});
    readNote(path)
      .then((text) => {
        if (stale) return;
        contentRef.current = text;
        editor.commands.setContent(text, false);
        // 지난번에 보던 자리로. 커서까지 되돌려야 이어서 쳐도 화면이 맨 위로 튀지 않는다.
        // (범위를 벗어난 위치는 TipTap이 문서 안으로 맞춰 준다)
        const view = loadView(path);
        editor.commands.focus(view ? view.pos : null);
        if (view) {
          // focus가 커서를 화면에 넣느라 스크롤을 건드리므로 그 뒤에 정확한 위치로 맞춘다
          requestAnimationFrame(() => {
            if (!stale && body) body.scrollTop = view.top;
          });
        }
      })
      .catch(() => {
        if (stale) return;
        contentRef.current = "";
        editor.commands.setContent("", false);
      });

    // 노트 전환·언마운트 시 대기 중인 저장을 즉시 반영한다
    return () => {
      stale = true;
      if (timer.current !== undefined) {
        window.clearTimeout(timer.current);
        timer.current = undefined;
      }
      const p = pending.current;
      pending.current = null;
      if (p) writeNote(p.path, p.content).catch(() => {});
    };
  }, [path, editor]);

  const flushNow = async () => {
    if (timer.current !== undefined) {
      window.clearTimeout(timer.current);
      timer.current = undefined;
    }
    const p = pending.current;
    pending.current = null;
    if (p) {
      try {
        await writeNote(p.path, p.content);
        markSaved();
      } catch {
        setSaveState("error");
      }
    }
  };

  // 외부 변경 감지 시 편집 중이 아니면 내용 다시 읽기, 종료 직전 미저장분 기록
  useEffect(() => {
    if (!editor) return;
    const unChanged = listen("notes-changed", () => {
      // 편집 중(포커스·대기 저장·디바운스)에는 디스크로 화면을 덮지 않는다.
      // 자동 저장이 파일 워처를 통해 자기 변경 이벤트로 되돌아와 입력을 방해하는 걸 막는다.
      if (pending.current || timer.current !== undefined || editor.isFocused) return;
      readNote(pathRef.current)
        .then((text) => {
          // 비동기 읽기를 기다리는 사이 편집이 재개됐으면 덮지 않는다 (오래된 내용으로 클로버 방지)
          if (pending.current || timer.current !== undefined || editor.isFocused) return;
          if (text !== contentRef.current) {
            contentRef.current = text;
            editor.commands.setContent(text, false);
          }
        })
        .catch(() => {});
    }).catch(() => () => {});
    const unQuit = listen("app-quitting", () => {
      rememberView(pathRef.current, editor, bodyRef.current);
      void flushNow();
    }).catch(() => () => {});
    // 헤더의 "캡처"로 찍은 그림을 커서 자리에 넣는다 (붙여넣기와 같은 경로)
    const unCapture = listen<CaptureDone>("capture-done", () => {
      if (captureTarget !== pathRef.current) return;
      captureTarget = null;
      captureSaveImage()
        .then((rel) => {
          const node = editor.state.schema.nodes.image.create({ src: rel });
          editor.view.dispatch(editor.state.tr.replaceSelectionWith(node));
        })
        .catch(() => setSaveState("error"));
    }).catch(() => () => {});
    return () => {
      void unChanged.then((f) => f());
      void unQuit.then((f) => f());
      void unCapture.then((f) => f());
    };
  }, [editor]);

  // 보던 자리(커서·스크롤)를 기억한다. 값은 움직일 때마다 잡아 두고 잠잠해지면 저장한다.
  // 메모를 옮기면 Editor가 통째로 다시 만들어지는데, 그때는 본문 div가 이미 문서에서 떨어져 나가
  // scrollTop이 0으로 읽힌다. 언마운트 시점에 읽으면 늦으므로 미리 들고 있어야 한다.
  useEffect(() => {
    const el = bodyRef.current;
    if (!el || !editor) return;
    const view = { pos: editor.state.selection.from, top: el.scrollTop };
    let save: number | undefined;
    const schedule = () => {
      if (save !== undefined) window.clearTimeout(save);
      save = window.setTimeout(() => saveView(pathRef.current, view), 250);
    };
    const onScroll = () => {
      view.top = el.scrollTop;
      schedule();
    };
    const onSelect = () => {
      view.pos = editor.state.selection.from;
      schedule();
    };
    el.addEventListener("scroll", onScroll, { passive: true });
    editor.on("selectionUpdate", onSelect);
    return () => {
      if (save !== undefined) {
        window.clearTimeout(save);
        saveView(pathRef.current, view); // 마지막 250ms 안의 움직임도 남긴다
      }
      el.removeEventListener("scroll", onScroll);
      editor.off("selectionUpdate", onSelect);
    };
  }, [editor]);

  // Ctrl+휠: 본문 글자 크기 확대/축소
  useEffect(() => {
    const el = bodyRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey) return;
      e.preventDefault();
      setFontSize(useSettings.getState().settings.fontSize + (e.deltaY < 0 ? 1 : -1));
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, []);

  // Ctrl+S: 대기 중인 변경 즉시 저장, Ctrl+0: 글자 크기 기본값 복귀
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "s") {
        e.preventDefault();
        if (pending.current) void flushNow();
        else setSaveState("saved"); // 변경이 없어도 저장됨 피드백
      } else if (e.ctrlKey && e.key === "0") {
        e.preventDefault();
        setFontSize(FONT_DEFAULT);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // "저장됨" 표시는 3초 뒤 자동으로 사라진다 (저장 실패는 계속 표시)
  useEffect(() => {
    if (saveState !== "saved") return;
    const t = window.setTimeout(() => setSaveState("idle"), 3000);
    return () => window.clearTimeout(t);
  }, [saveState]);

  useEffect(() => {
    setTitleDraft(title);
  }, [title]);

  // 버튼을 누르면 편집기에서 포커스가 빠지지만 ProseMirror는 선택 범위를 그대로
  // 들고 있어서, 팝오버를 열 때 읽어 두면 끌어 놓은 부분만 옮길 수 있다.
  const captureSelection = () => {
    const sel = editor?.state.selection;
    setMoveSel(sel && !sel.empty ? { from: sel.from, to: sel.to } : null);
  };

  // "폴더로 저장" 팝오버 열기 (폴더 목록은 열 때마다 새로 읽는다)
  const openSavePop = async () => {
    captureSelection();
    setSaveDir("");
    setSaveName("");
    setSaveErr(null);
    setAppendPop(false);
    setSavePop(true);
    try {
      setSaveFolders(flattenTree(await listTree()).filter((n) => n.isDir));
    } catch (e) {
      setSaveErr(String(e));
    }
  };

  // "이어서 붙이기" 팝오버 열기 (붙일 대상은 메모라서 폴더까지 함께 보여 준다)
  const openAppendPop = async () => {
    captureSelection();
    setAppendQuery("");
    setAppendIndex(0);
    setSaveErr(null);
    setSavePop(false);
    setAppendPop(true);
    try {
      setAppendTree(await listTree());
    } catch (e) {
      setSaveErr(String(e));
    }
  };

  // 옮기기가 끝나면 QuickMemo.md는 비워지므로, 그 뒤에 옛 내용이 다시 쓰이지 않도록
  // 대기 중인 자동 저장을 버린다
  const dropPendingSave = () => {
    if (timer.current !== undefined) {
      window.clearTimeout(timer.current);
      timer.current = undefined;
    }
    pending.current = null;
  };

  // 옮길 조각과 빠른 메모에 남길 내용을 만든다. 선택 범위가 있으면 그 부분만
  // 떼어 내고 나머지를 남긴다. 아직 편집기는 건드리지 않고 결과 문서만 계산해
  // 두었다가, 파일 기록이 성공한 뒤에 finishMove로 화면에 반영한다.
  const sliceForMove = () => {
    const md = editor?.storage.markdown.serializer;
    if (!editor || !md || !moveSel) {
      return { sel: null, body: contentRef.current.trim(), rest: "" };
    }
    const { from, to } = moveSel;
    return {
      sel: moveSel,
      body: md.serialize(editor.state.doc.cut(from, to)).trim(),
      rest: md.serialize(editor.state.tr.delete(from, to).doc),
    };
  };

  const finishMove = (sel: { from: number; to: number } | null) => {
    if (sel) {
      // deleteRange가 onUpdate를 태워 contentRef와 자동 저장을 알아서 맞춘다
      editor?.commands.deleteRange(sel);
      setSaveState("saved");
    } else {
      contentRef.current = "";
      editor?.commands.setContent("", false);
      setSaveState("saved");
    }
  };

  const emptyMoveError = (sel: unknown) =>
    sel ? "선택한 부분이 비어 있습니다" : "빠른 메모가 비어 있습니다";

  const confirmSaveToFolder = async () => {
    const name = saveName.trim();
    if (!name) return;
    const { sel, body, rest } = sliceForMove();
    if (!body) {
      setSaveErr(emptyMoveError(sel));
      return;
    }
    dropPendingSave();
    try {
      await saveQuickMemo(saveDir, name, body, rest);
      finishMove(sel);
      setSavePop(false);
    } catch (e) {
      setSaveErr(String(e));
    }
  };

  const confirmAppend = async (appendPath: string | undefined) => {
    if (!appendPath) return;
    const { sel, body, rest } = sliceForMove();
    if (!body) {
      setSaveErr(emptyMoveError(sel));
      return;
    }
    dropPendingSave();
    try {
      await appendQuickMemo(appendPath, `---\n\n${todayStr()}\n\n${body}`, rest);
      finishMove(sel);
      setAppendPop(false);
    } catch (e) {
      setSaveErr(String(e));
    }
  };

  // "이어서 붙이기"의 후보 (Enter는 강조된 줄에 붙인다)
  const appendChoices = appendPop ? noteChoices(appendTree, appendQuery, path) : [];
  const appendPick = appendChoices[Math.min(appendIndex, appendChoices.length - 1)] as MenuItem | undefined;

  // 백링크: 본문에 [[이 메모]]를 둔 다른 메모. 메모를 열 때 한 번 찾는다 (다른 메모를 열 수 있는 화면에서만)
  const canLink = !compact && !!onOpenNote && !isQuickMemo;
  useEffect(() => {
    setBacklinks([]);
    if (!canLink) return;
    let stale = false;
    searchNotes(`[[${path.replace(/\.md$/i, "")}]]`)
      .then((hits) => {
        if (!stale) setBacklinks(hits.filter((h) => h.path !== path && h.path !== QUICK_MEMO));
      })
      .catch(() => {});
    return () => {
      stale = true;
    };
  }, [path, canLink]);
  // 상위 페이지는 헤더 경로에 이미 있으므로 뺀다
  const shownBacklinks = backlinks.filter((h) => !ancestors?.some((a) => a.path === h.path));

  // 목차: 본문의 제목들을 모아 보여 주고, 고르면 그 자리로 간다
  const openOutline = () => {
    if (!editor) return;
    const heads: Heading[] = [];
    editor.state.doc.descendants((node, pos) => {
      if (node.type.name === "heading" && node.textContent.trim()) {
        heads.push({ level: node.attrs.level as number, text: node.textContent, pos });
      }
    });
    setOutline(heads);
  };
  const jumpToHeading = (pos: number) => {
    setOutline(null);
    if (!editor) return;
    editor.chain().focus().setTextSelection(pos + 1).run();
    (editor.view.nodeDOM(pos) as HTMLElement | null)?.scrollIntoView({ block: "start" });
  };
  // 목차가 떠 있을 때 Esc는 목차만 닫는다 (캡처 단계에서 먼저 받아 창 숨김을 막는다)
  useEffect(() => {
    if (!outline) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopImmediatePropagation(); // Esc 한 번에 한 겹만 닫는다
      setOutline(null);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [outline]);

  const commitTitle = async () => {
    if (cancelTitle.current) {
      cancelTitle.current = false;
      setTitleDraft(title);
      return;
    }
    const name = titleDraft.trim();
    if (isQuickMemo || !name || name === title) {
      setTitleDraft(title);
      return;
    }
    // 제목 변경 전에 미저장 본문을 먼저 기록해 내용 유실을 막는다
    await flushNow();
    const ok = await onRename(name);
    if (!ok) setTitleDraft(title);
  };

  return (
    <section
      className={"editor" + (compact ? " compact" : "")}
      data-theme={memoTheme === "auto" ? undefined : memoTheme}
    >
      {compact ? (
        <span className="save-state floating">{SAVE_LABEL[saveState]}</span>
      ) : (
        <header className="editor-header">
          {ancestors && ancestors.length > 0 && (
            <nav className="crumbs" aria-label="상위 페이지">
              {ancestors.map((a) => (
                <button
                  key={a.path}
                  className="crumb"
                  title={`${a.path} 열기`}
                  onClick={() => onOpenNote?.(a.path)}
                >
                  {a.name}
                </button>
              ))}
            </nav>
          )}
          <input
            className="title-input"
            value={titleDraft}
            readOnly={isQuickMemo}
            spellCheck={false}
            title={isQuickMemo ? undefined : "클릭해서 제목 수정"}
            onChange={(e) => setTitleDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.currentTarget.blur();
              } else if (e.key === "Escape") {
                cancelTitle.current = true;
                e.currentTarget.blur();
              }
            }}
            onBlur={() => void commitTitle()}
          />
          {!isQuickMemo && (
            <button
              className={"fav-toggle" + (isFavorite ? " on" : "")}
              title={isFavorite ? "즐겨찾기 해제" : "즐겨찾기 추가"}
              aria-label={isFavorite ? "즐겨찾기 해제" : "즐겨찾기 추가"}
              onClick={onToggleFavorite}
            >
              {isFavorite ? "★" : "☆"}
            </button>
          )}
          <span className="save-state">{SAVE_LABEL[saveState]}</span>
          {times?.modified !== undefined && (
            <span
              className="note-date"
              title={
                `수정 ${fullTime(times.modified)}` +
                (times.created !== undefined ? ` · 만든 날짜 ${fullTime(times.created)}` : "")
              }
            >
              수정 {relativeTime(times.modified)}
            </span>
          )}
          <button className="save-to-folder-btn" title="본문의 제목 목록 — 고르면 그 자리로" onClick={openOutline}>
            목차
          </button>
          <button
            className="save-to-folder-btn"
            title="화면 일부를 끌어서 캡처해 여기에 넣기 (클립보드에도 복사)"
            onClick={() => {
              captureTarget = path;
              captureStart("region").catch(() => {
                captureTarget = null;
                setSaveState("error");
              });
            }}
          >
            캡처
          </button>
          {isQuickMemo && (
            <>
              <button
                className="save-to-folder-btn"
                title="빠른 메모를 기존 메모 끝에 구분선·날짜와 함께 이어 붙이기"
                onClick={() => void openAppendPop()}
              >
                이어서 붙이기
              </button>
              <button
                className="save-to-folder-btn"
                title="빠른 메모를 폴더에 새 메모로 저장"
                onClick={() => void openSavePop()}
              >
                폴더로 저장
              </button>
            </>
          )}
          {onClose && (
            <button
              className="split-close"
              title="분할 창 닫기"
              aria-label="분할 창 닫기"
              onClick={onClose}
            >
              ×
            </button>
          )}
        </header>
      )}
      {isQuickMemo && savePop && (
        <>
          <div className="ctx-backdrop" onClick={() => setSavePop(false)} />
          <div className="save-pop">
            {moveSel && <div className="save-pop-hint">끌어 놓은 부분만 옮깁니다</div>}
            <label>
              폴더
              <select value={saveDir} onChange={(e) => setSaveDir(e.target.value)}>
                <option value="">메모 루트</option>
                {saveFolders.map((f) => (
                  <option key={f.path} value={f.path}>
                    {"  ".repeat(f.depth) + f.name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              이름
              <input
                value={saveName}
                autoFocus
                spellCheck={false}
                placeholder="메모 이름"
                onChange={(e) => setSaveName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") void confirmSaveToFolder();
                  else if (e.key === "Escape") setSavePop(false);
                }}
              />
            </label>
            {saveErr && <div className="save-pop-error">{saveErr}</div>}
            <div className="save-pop-actions">
              <button onClick={() => setSavePop(false)}>취소</button>
              <button
                className="primary"
                disabled={!saveName.trim()}
                onClick={() => void confirmSaveToFolder()}
              >
                저장
              </button>
            </div>
          </div>
        </>
      )}
      {isQuickMemo && appendPop && (
        <>
          <div className="ctx-backdrop" onClick={() => setAppendPop(false)} />
          <div className="save-pop">
            {moveSel && <div className="save-pop-hint">끌어 놓은 부분만 옮깁니다</div>}
            <label>
              이어 붙일 메모 (최근에 고친 순, 이름으로 찾기)
              <input
                value={appendQuery}
                autoFocus
                spellCheck={false}
                placeholder="메모 이름…"
                onChange={(e) => {
                  setAppendQuery(e.target.value);
                  setAppendIndex(0);
                }}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing) return;
                  const n = appendChoices.length;
                  if (e.key === "ArrowDown") {
                    e.preventDefault();
                    if (n) setAppendIndex((i) => (Math.min(i, n - 1) + 1) % n);
                  } else if (e.key === "ArrowUp") {
                    e.preventDefault();
                    if (n) setAppendIndex((i) => (Math.min(i, n - 1) - 1 + n) % n);
                  } else if (e.key === "Enter") {
                    e.preventDefault();
                    void confirmAppend(appendPick && `${appendPick.id}.md`);
                  } else if (e.key === "Escape") {
                    e.preventDefault(); // 팝오버만 닫고 창은 숨기지 않는다
                    setAppendPop(false);
                  }
                }}
              />
            </label>
            <ul className="pick-list">
              {appendChoices.length === 0 && <li className="palette-none">찾는 메모가 없습니다</li>}
              {appendChoices.map((c, i) => (
                <li
                  key={c.id}
                  className={"palette-item" + (c === appendPick ? " active" : "")}
                  onMouseMove={() => setAppendIndex(i)}
                  onClick={() => void confirmAppend(`${c.id}.md`)}
                >
                  <span className="palette-label">{c.label}</span>
                  {c.hint && <span className="palette-hint">{c.hint}</span>}
                </li>
              ))}
            </ul>
            {saveErr && <div className="save-pop-error">{saveErr}</div>}
            <div className="save-pop-actions">
              <button onClick={() => setAppendPop(false)}>취소</button>
            </div>
          </div>
        </>
      )}
      {outline && (
        <>
          <div className="ctx-backdrop" onClick={() => setOutline(null)} />
          <div className="save-pop outline-pop">
            {outline.length === 0 ? (
              <div className="palette-none">제목이 없습니다. 줄 처음에 "# "을 치거나 "/제목"으로 만들면 여기 모입니다</div>
            ) : (
              outline.map((h) => (
                <button
                  key={h.pos}
                  className="outline-row"
                  style={{ paddingLeft: 8 + (h.level - 1) * 12 }}
                  onClick={() => jumpToHeading(h.pos)}
                >
                  {h.text}
                </button>
              ))
            )}
          </div>
        </>
      )}
      <div className="editor-body" ref={bodyRef} style={{ fontSize: `${fontSize}px` }}>
        <EditorContent className="editor-content" editor={editor} />
      </div>
      {shownBacklinks.length > 0 && (
        <nav className="backlinks" aria-label="이 메모를 가리키는 메모">
          <span className="backlinks-title">여기로 오는 링크</span>
          {shownBacklinks.map((h) => (
            <button key={h.path} className="backlink" title={`${h.path} 열기`} onClick={() => onOpenNote?.(h.path)}>
              {noteName(h.path)}
            </button>
          ))}
        </nav>
      )}
      {editor && <SelectionMenu editor={editor} />}
      {editor && <TableMenu editor={editor} />}
      {editor && slash && slashItems.length > 0 && (
        <SlashMenu
          editor={editor}
          range={slash}
          items={slashItems}
          index={Math.min(slashIndex, slashItems.length - 1)}
          onHover={setSlashIndex}
          onPick={runSlash}
        />
      )}
    </section>
  );
}

// 클릭된 곳이 하위 페이지 블록이면 그 메모 경로(.md 포함)
function subpageAt(event: MouseEvent): string | null {
  const path = (event.target as HTMLElement | null)?.closest("[data-subpage]")?.getAttribute("data-subpage");
  return path ? `${path}.md` : null;
}
