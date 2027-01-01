// Shared MCP tool response helpers
export function toolResult(data) {
    return { content: [{ type: "text", text: JSON.stringify(data) }] };
}
export function toolError(message) {
    return toolResult({ error: message });
}
export const NOT_IMPORTED = "The conversations that lore has indexed are not imported yet. Call the index tool: it does that first.";
