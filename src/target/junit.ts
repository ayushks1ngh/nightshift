/** One test case from pytest's JUnit XML. */
export interface TestCase {
  /** `<classname>::<name>`, as pytest writes them. */
  id: string;
  outcome: "passed" | "failed" | "error" | "skipped";
  /** The `message` attribute of the failure, error or skip; empty when it passed. */
  message: string;
  /** The body of the failure, error or skip: pytest's long report. */
  text: string;
}

export interface JunitReport {
  tests: TestCase[];
  /** Errors pytest hit while collecting, before any test ran. */
  collectionErrors: TestCase[];
}

const ENTITIES: Readonly<Record<string, string>> = { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'" };

/** Decodes XML character and entity references. */
export function decodeXml(text: string): string {
  return text.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-z]+);/g, (whole, ref: string) => {
    if (ref.startsWith("#x")) {
      return String.fromCodePoint(Number.parseInt(ref.slice(2), 16));
    }
    if (ref.startsWith("#")) {
      return String.fromCodePoint(Number.parseInt(ref.slice(1), 10));
    }
    return ENTITIES[ref] ?? whole;
  });
}

const isNameChar = (char: string) => /[\w:.-]/.test(char);
const isSpace = (char: string) => /\s/.test(char);

/**
 * The `name="value"` and `name='value'` pairs in a tag's attribute text, values decoded. Text that is
 * not such a pair is skipped. Plain scanning in linear time, as the XML comes from outside.
 */
export function attributes(tag: string): Record<string, string> {
  const result: Record<string, string> = {};
  // A quote after its last occurrence can never close, so the search for it is skipped.
  const lastQuote: Readonly<Record<string, number>> = { '"': tag.lastIndexOf('"'), "'": tag.lastIndexOf("'") };
  let at = 0;
  while (at < tag.length) {
    if (!isNameChar(tag[at] as string)) {
      at++;
      continue;
    }
    const start = at;
    while (at < tag.length && isNameChar(tag[at] as string)) {
      at++;
    }
    // On no match, the scan goes on from the end of this name: no position inside it can match either.
    const name = tag.slice(start, at);
    let next = skipSpaces(tag, at);
    if (tag[next] !== "=") {
      continue;
    }
    next = skipSpaces(tag, next + 1);
    const quote = tag[next] ?? "";
    const last = lastQuote[quote];
    if (last === undefined || last <= next) {
      continue;
    }
    const close = tag.indexOf(quote, next + 1);
    result[name] = decodeXml(tag.slice(next + 1, close));
    at = close + 1;
  }
  return result;
}

function skipSpaces(text: string, from: number): number {
  let at = from;
  while (at < text.length && isSpace(text[at] as string)) {
    at++;
  }
  return at;
}

/** Removes every `<...>` tag; a `<` with no `>` after it is kept as text. */
export function stripTags(text: string): string {
  let out = "";
  let at = 0;
  for (;;) {
    const open = text.indexOf("<", at);
    const close = open === -1 ? -1 : text.indexOf(">", open + 1);
    if (close === -1) {
      return out + text.slice(at);
    }
    out += text.slice(at, open);
    at = close + 1;
  }
}

// Text outside CDATA sections is decoded; text inside them is kept as written.
function bodyText(raw: string): string {
  return raw
    .split(/(<!\[CDATA\[[\s\S]*?\]\]>)/)
    .map((part) => (part.startsWith("<![CDATA[") ? part.slice(9, -3) : decodeXml(stripTags(part))))
    .join("");
}

// The first <failure>, <error> or <skipped> element in a test case's body, in that order of weight.
const RESULT_KINDS = [
  ["failure", "failed"],
  ["error", "error"],
  ["skipped", "skipped"],
] as const;

function resultOf(body: string): Pick<TestCase, "outcome" | "message" | "text"> {
  for (const [tag, outcome] of RESULT_KINDS) {
    const match = new RegExp(`<${tag}\\b([^>]*?)(?:/>|>([\\s\\S]*?)</${tag}>)`).exec(body);
    if (match !== null) {
      return { outcome, message: attributes(match[1] ?? "").message ?? "", text: bodyText(match[2] ?? "") };
    }
  }
  return { outcome: "passed", message: "", text: "" };
}

/** Parses pytest's JUnit XML. Throws when the text holds no `<testsuite>`. */
export function parseJunit(xml: string): JunitReport {
  if (!/<testsuite\b/.test(xml)) {
    throw new Error("not a JUnit report: no <testsuite> element");
  }
  const tests: TestCase[] = [];
  const collectionErrors: TestCase[] = [];
  for (const match of xml.matchAll(/<testcase\b([^>]*?)(?:\/>|>([\s\S]*?)<\/testcase>)/g)) {
    const attrs = attributes(match[1] ?? "");
    const classname = attrs.classname ?? "";
    const name = attrs.name ?? "";
    const test: TestCase = { id: classname === "" ? name : `${classname}::${name}`, ...resultOf(match[2] ?? "") };
    // pytest reports a module it could not collect as a test case with an empty classname.
    const collection = test.outcome === "error" && (classname === "" || test.message === "collection failure");
    (collection ? collectionErrors : tests).push(test);
  }
  return { tests, collectionErrors };
}

/**
 * True when a JUnit test case is the pytest node `nodeId`, such as
 * `tests/test_format.py::TestX::test_y[case]` against classname `tests.test_format.TestX`, name `test_y[case]`.
 */
export function isNode(test: Pick<TestCase, "id">, nodeId: string): boolean {
  return dotted(test.id) === dotted(nodeId);
}

function dotted(id: string): string {
  const bracket = id.indexOf("[");
  const path = bracket === -1 ? id : id.slice(0, bracket);
  const params = bracket === -1 ? "" : id.slice(bracket);
  return path.replace(/\.py(?=::|$)/, "").replace(/::|\//g, ".") + params;
}
