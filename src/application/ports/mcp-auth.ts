export interface McpIdentity {
	owner: string;
}
export type AuthenticateMcp = (token: string) => Promise<McpIdentity>;
