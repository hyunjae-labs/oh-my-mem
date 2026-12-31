import { projectFilter } from "../utils/path.js";
import { toolResult } from "./helpers.js";
export async function handleListSessions(db, params) {
    const limit = Math.min(params.limit || 20, 100);
    const sortDir = params.sort === "oldest" ? "ASC" : "DESC";
    const filterConditions = [
        "sc.chunk_count > 0",
    ];
    const queryParams = [];
    if (params.project) {
        const filter = projectFilter(params.project);
        filterConditions.push(filter.sql);
        queryParams.push(...filter.params);
    }
    const filterClause = "WHERE " + filterConditions.join(" AND ");
    const sessions = db
        .prepare(`WITH sc AS (
         SELECT session_id, COUNT(*) as chunk_count
         FROM chunks GROUP BY session_id
       )
       SELECT s.session_id, p.path as project, p.name as project_name,
              s.branch, s.started_at, s.model, s.intent, s.turn_count,
              s.indexed_at IS NOT NULL as indexed,
              sc.chunk_count
       FROM sessions s
       JOIN projects p ON p.id = s.project_id
       JOIN sc ON sc.session_id = s.id
       ${filterClause}
       ORDER BY s.started_at ${sortDir}
       LIMIT ?`)
        .all(...queryParams, limit);
    const totalSessions = db.prepare("SELECT COUNT(*) as count FROM sessions s WHERE EXISTS (SELECT 1 FROM chunks c WHERE c.session_id = s.id)").get().count;
    const totalIndexed = db
        .prepare("SELECT COUNT(*) as count FROM sessions s WHERE s.indexed_at IS NOT NULL AND EXISTS (SELECT 1 FROM chunks c WHERE c.session_id = s.id)")
        .get().count;
    const result = {
        sessions: sessions.map((s) => ({
            ...s,
            indexed: Boolean(s.indexed),
        })),
        total_sessions: totalSessions,
        total_indexed: totalIndexed,
    };
    return toolResult(result);
}
