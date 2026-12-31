import { homedir } from "node:os";
import { dirname } from "node:path";
import type { Db } from "../db/sqlite.js";
import { vectorBlob } from "../db/queries.js";
import { claudeDirName, pathToDirName, projectFilter } from "../utils/path.js";
import { queryTerms, splitTalk, splitWords } from "./words.js";

export interface TalkFilter {
  project?: string;
  session?: string;
  branch?: string;
  /** UTC, in the form of the stored timestamps */
  after?: string;
  before?: string;
}

// Tuned on a large collection; change them only with a new measurement
const WORD_CANDIDATES = 400;
const WORD_DEPTH = 60;
const MEANING_QUERIES = 3;
const MEANING_DEPTH = 25;
const MEANING_WEIGHT = 0.5;
export const RANK_OFFSET = 20;
/** Passages that start with the same text are copies, e.g. of a resumed session. */
const SAME_START = 500;
const WHOLE_PASSAGES = 2;
const WHOLE_LENGTH = 900;
const SNIPPET_LENGTH = 450;
const USER_WORDS_LENGTH = 120;

const oneLine = (text: string): string => text.replace(/\s+/g, " ").trim();
const cut = (text: string, length: number): string => (text.length > length ? text.slice(0, length).trimEnd() + "…" : text);

/** The filter as SQL on `c`, `s` and `p`; it goes into both searches, so that neither loses hits to it. */
function filterSql(filter: TalkFilter): { sql: string; params: string[] } | null {
  const conditions: string[] = [];
  const params: string[] = [];
  const add = (sql: string, ...values: string[]): void => {
    conditions.push(sql);
    params.push(...values);
  };
  if (filter.project) {
    const project = projectFilter(filter.project);
    add(project.sql, ...project.params);
  }
  if (filter.session) add("s.session_id = ?", filter.session);
  if (filter.branch) add("s.branch = ?", filter.branch);
  if (filter.after) add("c.timestamp >= ?", filter.after);
  if (filter.before) add("c.timestamp < ?", filter.before);
  if (conditions.length === 0) return null;
  return {
    sql: `SELECT c.id FROM chunks c JOIN sessions s ON s.id = c.session_id JOIN projects p ON p.id = s.project_id
          WHERE ${conditions.join(" AND ")}`,
    params,
  };
}

interface Passage {
  id: number;
  session_id: number;
  turn_start: number | null;
  content: string;
  timestamp: string | null;
  dir_name: string;
}

/** One search over the conversations. Keeps what it has looked up, so make a new one for each search. */
export class TalkSearch {
  private readonly total: number;
  private readonly matches = new Map<string, Set<number>>();
  private readonly starts = new Map<number, string>();
  private readonly filter: { sql: string; params: string[] } | null;

  constructor(private readonly db: Db, filter: TalkFilter = {}) {
    this.total = (db.prepare("SELECT COUNT(*) AS n FROM talk_words_docsize").get() as { n: number }).n;
    this.filter = filterSql(filter);
  }

  /** The passages for `queries`, best first. `meanings` are the vectors of the queries, as far as there are any. */
  find(queries: string[], meanings: Float32Array[], limit: number): number[] {
    // By the text the passages start with: copies of one add up instead of splitting the score
    const scores = new Map<string, { id: number; score: number }>();
    const add = (ids: Iterable<number>, depth: number, weight: number): void => {
      const seen = new Set<string>();
      for (const id of ids) {
        const start = this.start(id);
        if (seen.has(start)) continue;
        const entry = scores.get(start) ?? { id, score: 0 };
        entry.score += weight / (RANK_OFFSET + seen.size);
        scores.set(start, entry);
        seen.add(start);
        if (seen.size >= depth) break;
      }
    };
    for (const query of queries) add(this.byWords(query), WORD_DEPTH, 1);
    for (const meaning of meanings.slice(0, MEANING_QUERIES)) add(this.byMeaning(meaning), MEANING_DEPTH, MEANING_WEIGHT);
    return [...scores.values()].sort((a, b) => b.score - a.score).slice(0, limit).map((entry) => entry.id);
  }

  /** BM25, times the share of the query's rare words that the passage holds. */
  private byWords(query: string): number[] {
    const terms = queryTerms(query).filter((term) => this.idf(term) > 0);
    if (terms.length === 0) return [];
    const rows = this.db
      .prepare(
        `SELECT rowid AS id, rank FROM talk_words WHERE talk_words MATCH ?
         ${this.filter ? `AND +rowid IN (${this.filter.sql})` : ""} ORDER BY rank LIMIT ${WORD_CANDIDATES}`
      )
      .all(terms.map(phrase).join(" OR "), ...(this.filter?.params ?? [])) as { id: number; rank: number }[];
    const held = (id: number): number =>
      terms.reduce((sum, term) => (this.matching(term).has(id) ? sum + this.idf(term) : sum), 0);
    return rows
      .map(({ id, rank }) => ({ id, score: -rank * held(id) }))
      .sort((a, b) => b.score - a.score)
      .map((row) => row.id);
  }

  private byMeaning(meaning: Float32Array): number[] {
    const rows = this.db
      .prepare(
        `SELECT rowid AS id FROM vec_chunks WHERE embedding MATCH ? AND k = ?
         ${this.filter ? `AND rowid IN (${this.filter.sql})` : ""} ORDER BY distance`
      )
      // More than needed: copies do not count
      .all(vectorBlob(meaning), MEANING_DEPTH * 2, ...(this.filter?.params ?? [])) as { id: number }[];
    return rows.map((row) => row.id);
  }

  private matching(term: string): Set<number> {
    let ids = this.matches.get(term);
    if (!ids) {
      const { list } = this.db
        .prepare("SELECT json_group_array(rowid) AS list FROM talk_words WHERE talk_words MATCH ?")
        .get(phrase(term)) as { list: string };
      ids = new Set(JSON.parse(list) as number[]);
      this.matches.set(term, ids);
    }
    return ids;
  }

  private idf(term: string): number {
    const df = this.matching(term).size;
    return df === 0 ? 0 : Math.log(1 + (this.total - df + 0.5) / (df + 0.5));
  }

  private start(id: number): string {
    let start = this.starts.get(id);
    if (start === undefined) {
      const row = this.db.prepare("SELECT substr(content, 1, ?) AS text FROM chunks WHERE id = ?").get(SAME_START * 2, id) as
        | { text: string }
        | undefined;
      start = row ? oneLine(row.text).slice(0, SAME_START) : `gone ${id}`;
      this.starts.set(id, start);
    }
    return start;
  }

  /** The lines of the answer: long text only for the best ones, which won in our tests. */
  show(ids: number[], queries: string[]): string[] {
    const get = this.db.prepare(
      `SELECT c.id, c.session_id, c.turn_start, c.content, c.timestamp, p.dir_name FROM chunks c
       JOIN sessions s ON s.id = c.session_id JOIN projects p ON p.id = s.project_id WHERE c.id = ?`
    );
    return ids.flatMap((id, i) => {
      const passage = get.get(id) as Passage | undefined;
      if (!passage) return []; // deleted meanwhile
      const text = this.excerpt(passage, queries, i < WHOLE_PASSAGES);
      return [`#${id} ${(passage.timestamp ?? "").slice(0, 10)} ${folderName(passage.dir_name)} | ${text}`];
    });
  }

  private excerpt(passage: Passage, queries: string[], whole: boolean): string {
    const { content } = passage;
    const length = whole ? WHOLE_LENGTH : SNIPPET_LENGTH;
    if (oneLine(content).length <= length) return oneLine(content);
    const { start, hit } = whole ? mostWords(content, queries, length) : this.bestHit(content, queries, length);
    const excerpt = (start > 0 ? "…" : "") + oneLine(content.slice(start, start + length)) + (start + length < content.length ? "…" : "");
    const asked = start > 0 ? this.userWords(passage, start, hit) : "";
    return asked ? `User: ${cut(asked, USER_WORDS_LENGTH)} → ${excerpt}` : excerpt;
  }

  /** Where the rarest words of the queries stand closest together. */
  private bestHit(text: string, queries: string[], length: number): { start: number; hit: number } {
    const lower = text.toLowerCase();
    const hits: { at: number; term: string }[] = [];
    for (const term of new Set(queries.flatMap(queryTerms))) {
      for (let at = lower.indexOf(term); at !== -1; at = lower.indexOf(term, at + term.length)) hits.push({ at, term });
    }
    let best = { start: 0, hit: 0, score: -1 };
    const starts = [...new Set(hits.map(({ at }) => Math.max(0, at - Math.floor(length / 4))))].sort((a, b) => a - b);
    for (const start of starts) {
      const inside = hits.filter(({ at }) => at >= start && at < start + length * 0.8);
      const score = [...new Set(inside.map(({ term }) => term))].reduce((sum, term) => sum + this.idf(term), 0);
      if (score > best.score) best = { start, hit: Math.min(...inside.map(({ at }) => at)), score };
    }
    return best;
  }

  /** What the user had asked, when `hit` is in the answer and the excerpt does not show the question. */
  private userWords(passage: Passage, start: number, hit: number): string {
    let before = passage.content.slice(0, hit);
    let from = lastUserPart(before);
    if (from >= start) return "";
    if (from === -1) {
      // A later part of a long turn: the question is in its first part
      const first = this.db
        .prepare("SELECT content FROM chunks WHERE session_id = ? AND turn_start = ? AND id < ? ORDER BY chunk_index LIMIT 1")
        .get(passage.session_id, passage.turn_start, passage.id) as { content: string } | undefined;
      before = first?.content ?? "";
      from = lastUserPart(before);
    }
    const to = before.indexOf("\n\nAssistant: ", from);
    return from === -1 || to === -1 ? "" : oneLine(before.slice(from + "User: ".length, to));
  }
}

/** Where the last "User: " that opens a paragraph starts, or -1. */
function lastUserPart(text: string): number {
  return `\n\n${text}`.lastIndexOf("\n\nUser: ");
}

function phrase(term: string): string {
  return `"${splitTalk(term).join(" ")}"`; // the words hold no quotes
}

/** Where `length` characters hold the most different words of the queries. */
function mostWords(text: string, queries: string[], length: number): { start: number; hit: number } {
  const wanted = new Set(queries.flatMap(splitWords));
  let best = { start: 0, count: -1 };
  for (let start = 0; start < text.length - length / 2; start += length / 3) {
    const count = new Set(splitWords(text.slice(start, start + length)).filter((word) => wanted.has(word))).size;
    if (count > best.count) best = { start, count };
  }
  return { start: best.start, hit: best.start };
}

/**
 * The end of a project's folder name. `dir_name` has "-" for every "/", so what the
 * project shares with this one, or else the home folder, is left out in front.
 */
function folderName(dirName: string): string {
  const name = dirName.replace(/^(?:codex|agy)-/, "").replace(/--claude-worktrees-.*$/, "");
  for (const parent of [dirname(process.env.CLAUDE_PROJECT_DIR || "/"), homedir()]) {
    for (const prefix of [claudeDirName(parent) + "-", pathToDirName(parent) + "-"]) {
      if (prefix.length > 1 && name.startsWith(prefix)) return name.slice(prefix.length).slice(-30);
    }
  }
  return name.slice(-30);
}
