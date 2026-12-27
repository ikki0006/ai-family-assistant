export type Portfolio = {
	accounts: { id: string; name: string; history: { seq: number; yen: number; at: string }[] }[];
};
export interface AssetApi {
	load(): Promise<Portfolio>;
}
