export interface McpMember {
	email: string;
	line_user_id?: string;
}

export const lineUserId = (value: unknown): value is string =>
	typeof value === "string" && /^U[0-9a-f]{32}$/.test(value);
export const accessEmail = (value: unknown): value is string =>
	typeof value === "string" && /^[^@,\s]+@[^@,\s]+\.[^@,\s]+$/.test(value);

function member(value: unknown): McpMember | undefined {
	if (!value || typeof value !== "object" || Array.isArray(value)) return;
	if (Object.keys(value).some((key) => key !== "email" && key !== "line_user_id")) return;
	const { email, line_user_id } = value as Record<string, unknown>;
	if (!accessEmail(email) || (line_user_id !== undefined && !lineUserId(line_user_id))) return;
	return { email, ...(line_user_id === undefined ? {} : { line_user_id }) };
}

export function parseMcpMembers(raw: unknown): McpMember[] | undefined {
	if (!Array.isArray(raw) || raw.length === 0) return;
	const members: McpMember[] = [];
	const emails = new Set<string>();
	const lines = new Set<string>();
	for (const value of raw) {
		const entry = member(value);
		if (!entry || emails.has(entry.email.toLowerCase())) return;
		if (entry.line_user_id && lines.has(entry.line_user_id)) return;
		emails.add(entry.email.toLowerCase());
		if (entry.line_user_id) lines.add(entry.line_user_id);
		members.push(entry);
	}
	return members;
}
