import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { queryTerms, splitTalk, splitWords } from "../../src/search/words.js";

describe("splitWords", () => {
  // Python has the same test with the same file
  const cases = JSON.parse(readFileSync(join(import.meta.dirname, "..", "words.json"), "utf-8")) as [string, string[]][];
  it.each(cases)("%j", (text, words) => expect(splitWords(text)).toEqual(words));
});

it("splitTalk also keeps a name with underscores whole", () => {
  expect(splitTalk("rename user_id, not a_b 배포_서버 ____"))
    .toEqual(["rename", "user_id", "user", "id", "not", "a_b", "배포", "서버"]);
});

it("queryTerms are the words of a query that can be looked up", () => {
  expect(queryTerms('Deploy (api-v2) "rsync" deploy ! 배포,')).toEqual(["deploy", "api-v2", "rsync", "배포"]);
});
