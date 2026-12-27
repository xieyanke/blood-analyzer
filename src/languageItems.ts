export type LanguageItemCategory =
  | "keyword"
  | "constant"
  | "primitive"
  | "prelude"
  | "attribute";

export interface LanguageItem {
  label: string;
  category: LanguageItemCategory;
  detail: string;
}

const CONTROL_KEYWORDS = [
  "if",
  "else",
  "match",
  "for",
  "in",
  "while",
  "loop",
  "break",
  "continue",
  "return",
  "defer",
  "errdefer",
  "try",
  "catch",
  "fail",
  "provide",
  "all",
  "race",
  "race_ok",
  "scope",
  "fork",
  "assert",
] as const;

const DECLARATION_KEYWORDS = [
  "namespace",
  "fn",
  "struct",
  "enum",
  "union",
  "trait",
  "impl",
  "type",
  "const",
  "let",
  "service",
  "layer",
  "bundle",
  "test",
  "extern",
] as const;

const MODIFIER_KEYWORDS = [
  "pub",
  "priv",
  "mut",
  "move",
  "view",
  "linear",
  "shareable",
] as const;

const CLAUSE_KEYWORDS = [
  "needs",
  "fails",
  "from",
  "requires",
  "ensures",
  "where",
  "is",
  "default",
  "region",
  "recur",
] as const;

const BOOLEAN_AND_SELF: readonly LanguageItem[] = [
  { label: "true", category: "constant", detail: "boolean literal" },
  { label: "false", category: "constant", detail: "boolean literal" },
  { label: "self", category: "keyword", detail: "self value" },
  { label: "Self", category: "prelude", detail: "implementing type" },
];

const PRIMITIVE_TYPES: readonly LanguageItem[] = [
  { label: "u8", category: "primitive", detail: "8-bit unsigned integer" },
  { label: "u16", category: "primitive", detail: "16-bit unsigned integer" },
  { label: "u32", category: "primitive", detail: "32-bit unsigned integer" },
  { label: "u64", category: "primitive", detail: "64-bit unsigned integer" },
  { label: "i8", category: "primitive", detail: "8-bit signed integer" },
  { label: "i16", category: "primitive", detail: "16-bit signed integer" },
  { label: "i32", category: "primitive", detail: "32-bit signed integer" },
  { label: "i64", category: "primitive", detail: "64-bit signed integer" },
  { label: "f16", category: "primitive", detail: "16-bit floating-point number" },
  { label: "f32", category: "primitive", detail: "32-bit floating-point number" },
  { label: "f64", category: "primitive", detail: "64-bit floating-point number" },
  { label: "bool", category: "primitive", detail: "boolean type" },
  { label: "str", category: "primitive", detail: "UTF-8 string type" },
  { label: "buf", category: "primitive", detail: "built-in buffer type" },
  { label: "simd", category: "primitive", detail: "SIMD vector type" },
  { label: "NoError", category: "primitive", detail: "infallible error type" },
];

const PRELUDE_TYPES: readonly string[] = [
  "Vec",
  "Box",
  "Option",
  "Result",
  "Map",
  "Set",
  "OrderedMap",
  "SecureMap",
  "VecDeque",
  "Ordering",
  "NotFound",
  "Malformed",
  "Overflow",
  "DivByZero",
  "Eq",
  "Ord",
  "Hash",
  "Show",
  "Copy",
  "Clone",
  "Default",
  "Discard",
  "Storable",
  "Portable",
  "Shareable",
  "Shared",
  "Mutex",
  "Atomic",
  "Channel",
  "Sink",
  "Task",
  "Arena",
  "Unsafe",
  "Json",
];

const ATTRIBUTES: readonly LanguageItem[] = [
  { label: "@derive", category: "attribute", detail: "derive trait implementations" },
  { label: "@repr", category: "attribute", detail: "memory representation attribute" },
  { label: "@align", category: "attribute", detail: "alignment attribute" },
  { label: "@export", category: "attribute", detail: "export C ABI symbol" },
  { label: "@c_fn", category: "attribute", detail: "C callback function attribute" },
  { label: "@tag", category: "attribute", detail: "test tag attribute" },
  { label: "@skip", category: "attribute", detail: "skip test attribute" },
  { label: "@timeout", category: "attribute", detail: "test timeout attribute" },
  { label: "@target", category: "attribute", detail: "target platform attribute" },
  { label: "@overflow", category: "attribute", detail: "integer overflow behavior" },
  { label: "@budget", category: "attribute", detail: "execution budget attribute" },
  { label: "@ptr", category: "attribute", detail: "raw C pointer parameter" },
  { label: "@objc", category: "attribute", detail: "Objective-C binding attribute" },
  { label: "@objc_class", category: "attribute", detail: "Objective-C class attribute" },
  { label: "@objc_super", category: "attribute", detail: "Objective-C super attribute" },
  { label: "@objc_block", category: "attribute", detail: "Objective-C block attribute" },
  { label: "@prelude", category: "attribute", detail: "prelude visibility marker" },
  { label: "@sealed", category: "attribute", detail: "sealed trait or service" },
];

export const BLOOD_LANGUAGE_ITEMS: readonly LanguageItem[] = [
  ...CONTROL_KEYWORDS.map((label) => ({
    label,
    category: "keyword" as const,
    detail: "control flow keyword",
  })),
  ...DECLARATION_KEYWORDS.map((label) => ({
    label,
    category: "keyword" as const,
    detail: "declaration keyword",
  })),
  ...MODIFIER_KEYWORDS.map((label) => ({
    label,
    category: "keyword" as const,
    detail: "modifier keyword",
  })),
  ...CLAUSE_KEYWORDS.map((label) => ({
    label,
    category: "keyword" as const,
    detail: "keyword",
  })),
  ...BOOLEAN_AND_SELF,
  ...PRIMITIVE_TYPES,
  ...PRELUDE_TYPES.map((label) => ({
    label,
    category: "prelude" as const,
    detail: "prelude type / trait",
  })),
];

export const BLOOD_ATTRIBUTE_ITEMS: readonly LanguageItem[] = ATTRIBUTES;

/**
 * Returns the column offset of `@` when the cursor is completing an attribute
 * (outside comments/strings), or `-1` otherwise.
 */
export function findAttributeStart(lineBeforeCursor: string): number {
  const match = /(?:^|[\s([,{;])(@[A-Za-z0-9_.]*)$/.exec(lineBeforeCursor);
  if (!match) {
    return -1;
  }
  return lineBeforeCursor.length - match[1].length;
}
