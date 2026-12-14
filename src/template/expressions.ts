/**
 * Zero-dependency, eval-free expression parser and evaluator for Buntic template directives
 * and inline `{{ ... }}` interpolations.
 * Supports nested paths (e.g. `position.x`, `items.length`), bracket member access
 * (`obj["key"]`, `items[0]`), `$` root context access (`$['kebab-key']`), literals
 * (numbers, strings, booleans, null, undefined), unary (`!`, `-`), relational
 * (`<`, `<=`, `>`, `>=`), equality (`===`, `!==`, `==`, `!=`), logical (`&&`, `||`),
 * nullish coalescing (`??`), ternary (`? :`), and parentheses.
 */

const FORBIDDEN_PATH_KEYS = new Set(["__proto__", "constructor", "prototype"]);

export class ExpressionSyntaxError extends Error {
  public readonly hint?: string;

  constructor(message: string, hint?: string) {
    super(message);
    this.name = "ExpressionSyntaxError";
    this.hint = hint;
  }
}

/**
 * Hybrid JS-style truthiness for Buntic templates:
 * `false`, `undefined`, `null`, `""`, `NaN`, `0` (`-0`), and empty arrays `[]` are falsy.
 */
export function isTruthy(val: unknown): boolean {
  if (val === undefined || val === null || val === false || val === "" || val === 0) return false;
  if (Array.isArray(val) && val.length === 0) return false;
  if (typeof val === "number" && Number.isNaN(val)) return false;
  return true;
}

export function readSafeProperty(obj: unknown, key: string | number): unknown {
  if (obj == null) return undefined;
  const keyStr = String(key);
  if (!keyStr || FORBIDDEN_PATH_KEYS.has(keyStr)) return undefined;

  if (typeof obj === "string") {
    if (keyStr === "length") return obj.length;
    if (typeof key === "number" && Number.isInteger(key) && key >= 0 && key < obj.length) {
      return obj[key];
    }
    if (/^\d+$/.test(keyStr)) {
      const idx = Number(keyStr);
      return idx >= 0 && idx < obj.length ? obj[idx] : undefined;
    }
    return undefined;
  }

  if (typeof obj !== "object") return undefined;

  if (Array.isArray(obj)) {
    if (keyStr === "length") return obj.length;
    if (Object.prototype.hasOwnProperty.call(obj, keyStr)) {
      return (obj as unknown as Record<string, unknown>)[keyStr];
    }
    return undefined;
  }

  if (!Object.prototype.hasOwnProperty.call(obj, keyStr)) {
    return undefined;
  }
  return (obj as Record<string, unknown>)[keyStr];
}

export function getNestedValue(obj: unknown, path: string): unknown {
  if (!obj || !path) return undefined;
  const parts = path.split(".");
  let cur: unknown = obj;

  for (const part of parts) {
    if (!part) return undefined;
    cur = readSafeProperty(cur, part);
    if (cur === undefined) return undefined;
  }

  return cur;
}

type TokenType =
  | "number"
  | "string"
  | "boolean"
  | "null"
  | "undefined"
  | "ident"
  | "op"
  | "dot"
  | "lbracket"
  | "rbracket"
  | "lparen"
  | "rparen"
  | "question"
  | "colon"
  | "eof";

interface Token {
  type: TokenType;
  value: string;
  numValue?: number;
  boolValue?: boolean;
  pos: number;
}

function tokenize(input: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  const len = input.length;

  while (i < len) {
    const ch = input[i];

    // Whitespace
    if (/\s/.test(ch)) {
      i++;
      continue;
    }

    // Disallow {{ }} inside expressions with an actionable hint
    if (ch === "{" && input[i + 1] === "{") {
      throw new ExpressionSyntaxError(
        `Unexpected "{{" in expression "${input}".`,
        `Do not wrap expressions in "{{ }}" inside is="...". Write the expression directly, e.g. is="age >= 18".`
      );
    }

    // Punctuation & grouping
    if (ch === "(") {
      tokens.push({ type: "lparen", value: "(", pos: i });
      i++;
      continue;
    }
    if (ch === ")") {
      tokens.push({ type: "rparen", value: ")", pos: i });
      i++;
      continue;
    }
    if (ch === "[") {
      tokens.push({ type: "lbracket", value: "[", pos: i });
      i++;
      continue;
    }
    if (ch === "]") {
      tokens.push({ type: "rbracket", value: "]", pos: i });
      i++;
      continue;
    }
    if (ch === ".") {
      tokens.push({ type: "dot", value: ".", pos: i });
      i++;
      continue;
    }
    if (ch === ":") {
      tokens.push({ type: "colon", value: ":", pos: i });
      i++;
      continue;
    }

    // 3-char operators
    const three = input.slice(i, i + 3);
    if (three === "===" || three === "!==") {
      tokens.push({ type: "op", value: three, pos: i });
      i += 3;
      continue;
    }

    // 2-char operators
    const two = input.slice(i, i + 2);
    if (
      two === "==" ||
      two === "!=" ||
      two === "<=" ||
      two === ">=" ||
      two === "&&" ||
      two === "||" ||
      two === "??"
    ) {
      tokens.push({ type: "op", value: two, pos: i });
      i += 2;
      continue;
    }

    if (ch === "?") {
      tokens.push({ type: "question", value: "?", pos: i });
      i++;
      continue;
    }

    // Single '=' helpful error
    if (ch === "=") {
      throw new ExpressionSyntaxError(
        `Unexpected assignment operator "=" at position ${i + 1} in expression "${input}".`,
        `Use "==" or "===" to compare values.`
      );
    }

    // Single '&' or '|' helpful error
    if (ch === "&" || ch === "|") {
      throw new ExpressionSyntaxError(
        `Unexpected operator "${ch}" at position ${i + 1} in expression "${input}".`,
        `Use "${ch}${ch}" for logical ${ch === "&" ? "AND" : "OR"}.`
      );
    }

    // 1-char operators
    if (ch === "<" || ch === ">" || ch === "!" || ch === "-") {
      tokens.push({ type: "op", value: ch, pos: i });
      i++;
      continue;
    }

    // String literals ('...' or "...")
    if (ch === "'" || ch === '"') {
      const quote = ch;
      const start = i;
      i++;
      let str = "";
      let closed = false;
      while (i < len) {
        const c = input[i];
        if (c === "\\" && i + 1 < len) {
          const next = input[i + 1];
          if (next === "n") str += "\n";
          else if (next === "t") str += "\t";
          else if (next === "r") str += "\r";
          else str += next;
          i += 2;
          continue;
        }
        if (c === quote) {
          closed = true;
          i++;
          break;
        }
        str += c;
        i++;
      }
      if (!closed) {
        throw new ExpressionSyntaxError(
          `Unterminated string literal starting at position ${start + 1} in expression "${input}".`
        );
      }
      tokens.push({ type: "string", value: str, pos: start });
      continue;
    }

    // Number literals (e.g. 0, 18, 3.14)
    if (/[0-9]/.test(ch)) {
      const start = i;
      let hasDot = false;
      while (i < len) {
        const c = input[i];
        if (/[0-9]/.test(c)) {
          i++;
        } else if (c === "." && !hasDot && i + 1 < len && /[0-9]/.test(input[i + 1])) {
          hasDot = true;
          i++;
        } else {
          break;
        }
      }
      const raw = input.slice(start, i);
      tokens.push({ type: "number", value: raw, numValue: Number(raw), pos: start });
      continue;
    }

    // Identifiers and keywords (e.g. props, $, true, null)
    if (/[a-zA-Z_$]/.test(ch)) {
      const start = i;
      while (i < len && /[a-zA-Z0-9_$]/.test(input[i])) {
        i++;
      }
      const raw = input.slice(start, i);
      if (raw === "true" || raw === "false") {
        tokens.push({ type: "boolean", value: raw, boolValue: raw === "true", pos: start });
      } else if (raw === "null") {
        tokens.push({ type: "null", value: raw, pos: start });
      } else if (raw === "undefined") {
        tokens.push({ type: "undefined", value: raw, pos: start });
      } else {
        tokens.push({ type: "ident", value: raw, pos: start });
      }
      continue;
    }

    throw new ExpressionSyntaxError(
      `Unexpected character "${ch}" at position ${i + 1} in expression "${input}".`
    );
  }

  tokens.push({ type: "eof", value: "", pos: len });
  return tokens;
}

type ExprNode =
  | { kind: "literal"; value: unknown }
  | { kind: "root" }
  | { kind: "ident"; name: string }
  | { kind: "member"; object: ExprNode; property: string; computed: false }
  | { kind: "member"; object: ExprNode; propertyExpr: ExprNode; computed: true }
  | { kind: "paren"; expr: ExprNode }
  | { kind: "unary"; op: "!" | "-"; operand: ExprNode }
  | { kind: "binary"; op: string; left: ExprNode; right: ExprNode }
  | { kind: "ternary"; cond: ExprNode; whenTrue: ExprNode; whenFalse: ExprNode };

class ExpressionParser {
  private tokens: Token[];
  private pos = 0;
  private rawInput: string;

  constructor(tokens: Token[], rawInput: string) {
    this.tokens = tokens;
    this.rawInput = rawInput;
  }

  private peek(): Token {
    return this.tokens[this.pos];
  }

  private consume(): Token {
    return this.tokens[this.pos++];
  }

  public parse(): ExprNode {
    const node = this.parseTernary();
    const trailing = this.peek();
    if (trailing.type !== "eof") {
      throw new ExpressionSyntaxError(
        `Unexpected token "${trailing.value}" at position ${trailing.pos + 1} in expression "${this.rawInput}".`
      );
    }
    return node;
  }

  private parseTernary(): ExprNode {
    const cond = this.parseNullishOrLogical();
    if (this.peek().type === "question") {
      this.consume();
      const whenTrue = this.parseTernary();
      if (this.peek().type !== "colon") {
        throw new ExpressionSyntaxError(
          `Expected ":" in ternary expression "${this.rawInput}".`
        );
      }
      this.consume();
      const whenFalse = this.parseTernary();
      return { kind: "ternary", cond, whenTrue, whenFalse };
    }
    return cond;
  }

  private parseNullishOrLogical(): ExprNode {
    const first = this.parseAnd();
    const next = this.peek();

    if (next.type === "op" && next.value === "??") {
      if (first.kind === "binary" && first.op === "&&") {
        throw new ExpressionSyntaxError(
          `Cannot mix "??" with "&&" without parentheses in expression "${this.rawInput}".`,
          `Wrap the "&&" expression in parentheses, e.g. "(a && b) ?? c".`
        );
      }
      let left = first;
      while (this.peek().type === "op" && this.peek().value === "??") {
        this.consume();
        const right = this.parseAnd();
        if (right.kind === "binary" && right.op === "&&") {
          throw new ExpressionSyntaxError(
            `Cannot mix "??" with "&&" without parentheses in expression "${this.rawInput}".`,
            `Wrap the "&&" expression in parentheses, e.g. "a ?? (b && c)".`
          );
        }
        if (this.peek().type === "op" && this.peek().value === "||") {
          throw new ExpressionSyntaxError(
            `Cannot mix "??" with "||" without parentheses in expression "${this.rawInput}".`,
            `Wrap one side in parentheses, e.g. "(a ?? b) || c".`
          );
        }
        left = { kind: "binary", op: "??", left, right };
      }
      return left;
    }

    let left = first;
    while (this.peek().type === "op" && this.peek().value === "||") {
      this.consume();
      const right = this.parseAnd();
      if (this.peek().type === "op" && this.peek().value === "??") {
        throw new ExpressionSyntaxError(
          `Cannot mix "||" with "??" without parentheses in expression "${this.rawInput}".`,
          `Wrap one side in parentheses, e.g. "(a || b) ?? c".`
        );
      }
      left = { kind: "binary", op: "||", left, right };
    }
    return left;
  }

  private parseAnd(): ExprNode {
    let left = this.parseEquality();
    while (this.peek().type === "op" && this.peek().value === "&&") {
      this.consume();
      const right = this.parseEquality();
      left = { kind: "binary", op: "&&", left, right };
    }
    return left;
  }

  private parseEquality(): ExprNode {
    let left = this.parseRelational();
    while (
      this.peek().type === "op" &&
      (this.peek().value === "===" ||
        this.peek().value === "!==" ||
        this.peek().value === "==" ||
        this.peek().value === "!=")
    ) {
      const op = this.consume().value;
      const right = this.parseRelational();
      left = { kind: "binary", op, left, right };
    }
    return left;
  }

  private parseRelational(): ExprNode {
    let left = this.parseUnary();
    while (
      this.peek().type === "op" &&
      (this.peek().value === "<" ||
        this.peek().value === "<=" ||
        this.peek().value === ">" ||
        this.peek().value === ">=")
    ) {
      const op = this.consume().value;
      const right = this.parseUnary();
      left = { kind: "binary", op, left, right };
    }
    return left;
  }

  private parseUnary(): ExprNode {
    const tok = this.peek();
    if (tok.type === "op" && (tok.value === "!" || tok.value === "-")) {
      this.consume();
      const operand = this.parseUnary();
      return { kind: "unary", op: tok.value, operand };
    }
    return this.parseMember();
  }

  private parseMember(): ExprNode {
    let expr = this.parsePrimary();

    while (true) {
      const tok = this.peek();
      if (tok.type === "dot") {
        this.consume();
        const propTok = this.peek();
        if (
          propTok.type === "ident" ||
          propTok.type === "boolean" ||
          propTok.type === "null" ||
          propTok.type === "undefined"
        ) {
          this.consume();
          expr = { kind: "member", object: expr, property: propTok.value, computed: false };
          continue;
        }
        if (propTok.type === "number" && /^\d+$/.test(propTok.value)) {
          this.consume();
          expr = { kind: "member", object: expr, property: propTok.value, computed: false };
          continue;
        }
        throw new ExpressionSyntaxError(
          `Expected property name after "." at position ${propTok.pos + 1} in expression "${this.rawInput}".`
        );
      }

      if (tok.type === "lbracket") {
        this.consume();
        const keyExpr = this.parseTernary();
        if (this.peek().type !== "rbracket") {
          throw new ExpressionSyntaxError(
            `Expected closing "]" in expression "${this.rawInput}".`
          );
        }
        this.consume();
        expr = { kind: "member", object: expr, propertyExpr: keyExpr, computed: true };
        continue;
      }

      break;
    }

    return expr;
  }

  private parsePrimary(): ExprNode {
    const tok = this.peek();

    if (tok.type === "number") {
      this.consume();
      return { kind: "literal", value: tok.numValue };
    }
    if (tok.type === "string") {
      this.consume();
      return { kind: "literal", value: tok.value };
    }
    if (tok.type === "boolean") {
      this.consume();
      return { kind: "literal", value: tok.boolValue };
    }
    if (tok.type === "null") {
      this.consume();
      return { kind: "literal", value: null };
    }
    if (tok.type === "undefined") {
      this.consume();
      return { kind: "literal", value: undefined };
    }
    if (tok.type === "ident") {
      this.consume();
      return tok.value === "$" ? { kind: "root" } : { kind: "ident", name: tok.value };
    }
    if (tok.type === "lparen") {
      this.consume();
      const inner = this.parseTernary();
      if (this.peek().type !== "rparen") {
        throw new ExpressionSyntaxError(
          `Expected closing ")" in expression "${this.rawInput}".`
        );
      }
      this.consume();
      return { kind: "paren", expr: inner };
    }

    throw new ExpressionSyntaxError(
      `Unexpected ${tok.type === "eof" ? "end of expression" : `token "${tok.value}"`} in expression "${this.rawInput}".`
    );
  }
}

function evalAst(node: ExprNode, context: Record<string, unknown>): unknown {
  switch (node.kind) {
    case "literal":
      return node.value;
    case "root":
      return context;
    case "ident":
      return readSafeProperty(context, node.name);
    case "member": {
      const obj = evalAst(node.object, context);
      if (node.computed) {
        const key = evalAst(node.propertyExpr, context);
        if (key === undefined || key === null || typeof key === "object" || typeof key === "boolean") {
          return undefined;
        }
        return readSafeProperty(obj, typeof key === "number" ? key : String(key));
      }
      return readSafeProperty(obj, node.property);
    }
    case "paren":
      return evalAst(node.expr, context);
    case "unary": {
      const operand = evalAst(node.operand, context);
      if (node.op === "!") {
        return !isTruthy(operand);
      }
      return -Number(operand);
    }
    case "ternary":
      return isTruthy(evalAst(node.cond, context))
        ? evalAst(node.whenTrue, context)
        : evalAst(node.whenFalse, context);
    case "binary": {
      if (node.op === "??") {
        const left = evalAst(node.left, context);
        return left !== undefined && left !== null ? left : evalAst(node.right, context);
      }
      if (node.op === "||") {
        const left = evalAst(node.left, context);
        return isTruthy(left) ? left : evalAst(node.right, context);
      }
      if (node.op === "&&") {
        const left = evalAst(node.left, context);
        return isTruthy(left) ? evalAst(node.right, context) : left;
      }

      const left = evalAst(node.left, context);
      const right = evalAst(node.right, context);

      switch (node.op) {
        case "===":
          return left === right;
        case "!==":
          return left !== right;
        case "==":
          // eslint-disable-next-line eqeqeq
          return left == right;
        case "!=":
          // eslint-disable-next-line eqeqeq
          return left != right;
        case "<":
          return (left as number) < (right as number);
        case "<=":
          return (left as number) <= (right as number);
        case ">":
          return (left as number) > (right as number);
        case ">=":
          return (left as number) >= (right as number);
        default:
          return false;
      }
    }
  }
}

/**
 * Extracts top-level variable names referenced in an expression, ignoring string literals,
 * property names after `.`, keywords, and the `$` root alias (recording `$['key']` keys).
 */
export function extractExpressionIdentifiers(expr: string): string[] {
  const trimmed = expr.trim();
  if (!trimmed) return [];
  try {
    const tokens = tokenize(trimmed);
    const ids: string[] = [];
    for (let i = 0; i < tokens.length; i++) {
      const tok = tokens[i];
      const prev = i > 0 ? tokens[i - 1] : undefined;
      if (tok.type === "ident" && prev?.type !== "dot") {
        if (tok.value === "$") {
          if (
            tokens[i + 1]?.type === "lbracket" &&
            tokens[i + 2]?.type === "string" &&
            tokens[i + 3]?.type === "rbracket"
          ) {
            ids.push(tokens[i + 2].value);
          }
        } else {
          ids.push(tok.value);
        }
      }
    }
    return ids;
  } catch {
    return [];
  }
}

/**
 * Safely parses and evaluates a template expression against `context`.
 */
export function evaluateExpression(expr: string, context: Record<string, unknown>): unknown {
  const trimmed = expr.trim();
  if (!trimmed) {
    throw new ExpressionSyntaxError("Condition expression cannot be empty.");
  }
  const tokens = tokenize(trimmed);
  const parser = new ExpressionParser(tokens, trimmed);
  const ast = parser.parse();
  return evalAst(ast, context);
}
