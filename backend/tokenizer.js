/**
 * SQL Tokenizer
 * Breaks raw SQL string into typed tokens for the parser to consume.
 */

const TokenType = {
  KEYWORD: 'KEYWORD',
  IDENTIFIER: 'IDENTIFIER',
  NUMBER: 'NUMBER',
  STRING: 'STRING',
  OPERATOR: 'OPERATOR',
  PUNCTUATION: 'PUNCTUATION',
  COMPARISON: 'COMPARISON',
  STAR: 'STAR',
  EOF: 'EOF',
};

// Reserved SQL keywords (uppercase for matching)
const KEYWORDS = new Set([
  'SELECT', 'FROM', 'WHERE', 'JOIN', 'INNER', 'LEFT', 'RIGHT',
  'ON', 'AND', 'OR', 'NOT', 'AS', 'ORDER', 'BY', 'GROUP',
  'HAVING', 'LIMIT', 'DISTINCT', 'NULL', 'IS', 'IN', 'BETWEEN',
  'LIKE', 'ASC', 'DESC', 'TRUE', 'FALSE',
]);

const COMPARISON_OPS = new Set(['=', '!=', '<>', '<', '>', '<=', '>=']);
const ARITHMETIC_OPS = new Set(['+', '-', '*', '/']);

/**
 * Tokenize a SQL string into an array of token objects.
 * Each token: { type, value, position }
 */
function tokenize(sql) {
  const tokens = [];
  let i = 0;

  while (i < sql.length) {
    // Skip whitespace
    if (/\s/.test(sql[i])) { i++; continue; }

    // Skip single-line comments (-- ...)
    if (sql[i] === '-' && sql[i + 1] === '-') {
      while (i < sql.length && sql[i] !== '\n') i++;
      continue;
    }

    const start = i;

    // String literals: 'value'
    if (sql[i] === "'") {
      i++;
      let str = '';
      while (i < sql.length && sql[i] !== "'") {
        if (sql[i] === '\\') i++; // escape
        str += sql[i++];
      }
      i++; // consume closing quote
      tokens.push({ type: TokenType.STRING, value: str, position: start });
      continue;
    }

    // Numbers: integers and decimals
    if (/[0-9]/.test(sql[i])) {
      let num = '';
      while (i < sql.length && /[0-9.]/.test(sql[i])) num += sql[i++];
      tokens.push({ type: TokenType.NUMBER, value: parseFloat(num), position: start });
      continue;
    }

    // Identifiers and keywords
    if (/[a-zA-Z_]/.test(sql[i])) {
      let word = '';
      while (i < sql.length && /[a-zA-Z0-9_.]/.test(sql[i])) word += sql[i++];
      const upper = word.toUpperCase();
      if (KEYWORDS.has(upper)) {
        tokens.push({ type: TokenType.KEYWORD, value: upper, position: start });
      } else {
        tokens.push({ type: TokenType.IDENTIFIER, value: word, position: start });
      }
      continue;
    }

    // Multi-char comparison operators: !=, <>, <=, >=
    const twoChar = sql.slice(i, i + 2);
    if (['!=', '<>', '<=', '>='].includes(twoChar)) {
      tokens.push({ type: TokenType.COMPARISON, value: twoChar, position: start });
      i += 2;
      continue;
    }

    // Single-char operators
    if (sql[i] === '*') {
      tokens.push({ type: TokenType.STAR, value: '*', position: start });
      i++; continue;
    }
    if (COMPARISON_OPS.has(sql[i]) || sql[i] === '=') {
      tokens.push({ type: TokenType.COMPARISON, value: sql[i], position: start });
      i++; continue;
    }
    if (ARITHMETIC_OPS.has(sql[i])) {
      tokens.push({ type: TokenType.OPERATOR, value: sql[i], position: start });
      i++; continue;
    }

    // Punctuation: parentheses, commas, semicolons
    if (/[(),;]/.test(sql[i])) {
      tokens.push({ type: TokenType.PUNCTUATION, value: sql[i], position: start });
      i++; continue;
    }

    // Unknown character – skip with warning
    console.warn(`Tokenizer: Unknown character '${sql[i]}' at position ${i}`);
    i++;
  }

  tokens.push({ type: TokenType.EOF, value: null, position: sql.length });
  return tokens;
}

module.exports = { tokenize, TokenType, KEYWORDS };