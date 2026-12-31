// Scripts written without spaces, and Korean with its endings: see docs/DATA.md,
// which Python follows too (tests/words.json).
const PAIRED = "\\u0e00-\\u0eff\\u1000-\\u109f\\u1100-\\u11ff\\u1780-\\u17ff\\u3040-\\u30ff\\u3130-\\u318f" +
    "\\u3400-\\u4dbf\\u4e00-\\u9fff\\uac00-\\ud7af\\uf900-\\ufaff";
const RUNS = new RegExp(`([${PAIRED}]+)|(?:(?![${PAIRED}])[\\p{L}\\p{N}_])+`, "gu");
function split(text, keepJoined) {
    const words = [];
    for (const [run, paired] of text.normalize("NFKC").toLowerCase().matchAll(RUNS)) {
        if (paired) {
            if (run.length === 1)
                words.push(run);
            for (let i = 0; i + 1 < run.length; i++)
                words.push(run.slice(i, i + 2));
            continue;
        }
        const parts = run.split("_").filter((part) => part);
        if (keepJoined && parts.length > 0 && run.includes("_"))
            words.push(run);
        for (const part of parts)
            if ([...part].length > 1)
                words.push(part);
    }
    return words;
}
/** The words of a record (note or fact) or of a query for records. */
export function splitWords(text) {
    return split(text, false);
}
/** The same for conversations, where a name such as `user_id` also stays whole. */
export function splitTalk(text) {
    return split(text, true);
}
/** The terms of a query for conversations: what stands between spaces and brackets. */
export function queryTerms(query) {
    const terms = query.toLowerCase().match(/[^\s,;"'()[\]{}]+/g) ?? [];
    return [...new Set(terms)].filter((term) => splitTalk(term).length > 0);
}
