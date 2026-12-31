// What the page looks like to the rules. Plain data, so every rule is a pure function.
export interface ElementStyles {
  color?: string;
  backgroundColor?: string;
  fontSize?: string;
  fontWeight?: string;
  fontFamily?: string;
  lineHeight?: string;
  padding?: string;
  margin?: string;
  borderRadius?: string;
  display?: string;
}

// The role and accessible name a screen reader would announce.
export interface A11yNode {
  role: string;
  name: string;
}

// Where the element comes from in source, when a dev build writes it into the page.
export interface SourceLocation {
  file: string;
  line?: number;
}

export type NoPicture = "typed" | "failed";

export interface ElementSnapshot {
  // Matches exactly this element. Use it to act on the element.
  selector: string;
  // A short form for people to read. It can match other elements too.
  label?: string;
  tag: string;
  text?: string;
  styles: ElementStyles;
  box?: { x?: number; y?: number; width: number; height: number };
  outerHTML?: string;
  // Left out when the role is not known.
  a11y?: A11yNode;
  ancestors?: Array<{ tag: string; id?: string; cls?: string; role?: string }>;
  // Position among siblings with the same tag, from 1.
  nth?: { index: number; total: number };
  attrs?: Record<string, string>;
  // The tabindex written in the HTML, when there is one.
  tabIndex?: number;
  source?: SourceLocation;
  screenshot?: string;
  // Why there is none. Something is typed on the page and nobody has asked for a picture, or Chrome gave none.
  noPicture?: NoPicture;
  // Characters of text directly inside this element, not in its children.
  ownTextLength?: number;
  // Part of a line of text, like a link in a sentence.
  inline?: boolean;
  // The browser chose the size of the sides that are small, not the page.
  browserSized?: boolean;
}

export interface PageSnapshot {
  fontFamilies: string[];
  fontSizesPx: number[];
  fontWeights: number[];
  textColors: string[];
  spacings: number[];
  // Each text or background color and how many elements use it.
  colorUsage?: Array<{ color: string; count: number }>;
}

// a11y: an accessibility failure. Only these can lower the score.
// note: something a person has to judge, about design or accessibility.
export type FindingCategory = "a11y" | "note" | "cross-browser" | "responsive";
export type Severity = "high" | "medium" | "low";

export interface StyleChange {
  property: string;
  from: string;
  to: string;
}

export interface ComputedFix {
  changes: StyleChange[];
  rationale: string;
}

// What a rule says before it is tied to an element.
export interface Problem {
  ruleId: string;
  title: string;
  category: FindingCategory;
  severity: Severity;
  message: string;
  fix?: ComputedFix;
}

export interface Finding extends Problem {
  // The exact element, or ":root" for the whole page.
  selector: string;
  label?: string;
}

// The result of one check of a page or of one element and what is inside it.
export interface Audit {
  findings: Finding[];
  // 0 to 100, from accessibility failures only. Null when the accessibility check did not run.
  score: number | null;
  // How many visible elements were looked at.
  checked: number;
  // What this check could not cover, in plain words.
  notChecked: string[];
}

export type ElementPacket = ElementSnapshot & Audit;
