export interface McpIdentity {
	owner: string;
	lineUserId?: string;
}
export type AuthenticateMcp = (token: string) => Promise<McpIdentity>;
