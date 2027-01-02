// Every row in the documented script has one checkpoint. Only the test harness can
// attest to updates, confirmed operations, fault injection or a non-unique outcome.
// Terms check the presentation of a fact in addition to its source, never in isolation.
export type Check = {
	test?: (RegExp | number)[];
	sameClause?: Term[];
	read?: string[];
	prior?: string[];
	from?: Record<string, number>;
	recheckMonth?: string;
	priorSearch?: string[];
	month?: number[];
	search?: string[];
	publicNameOnly?: boolean;
	officialHours?: boolean;
	fault?: "read" | "proposal";
	ackTimeout?: boolean;
	write?: string[];
	reject?: RegExp;
	// Restrict evidence to this turn when later turns introduce other amounts.
	amounts?: number[];
	reviewFrequency?: boolean;
	silent?: boolean;
	failure?: boolean;
	verify?: boolean;
};
type Term = RegExp | number;
const read = (area: string, ...test: Term[]): Check => ({ read: area.split("+"), test });
// The turn actually re-read the source, or an earlier delivered result in this same run
// supplies it. Earlier observations can never satisfy a required fresh read.
const reuse = (area: string, ...test: Term[]): Check => ({ prior: area.split("+"), test });
const assets = (month: number | number[], ...test: Term[]): Check => ({
	...read("assets", ...test),
	month: [month].flat(),
});
// An operation, a clock tick, fixture update, or a condition requiring semantic review.
// An unchecked state or a missing event is never counted as successful.
const verify = (...test: Term[]): Check => ({ test, verify: true });
const event = (...write: string[]): Check => ({ verify: true, write });
const silent: Check = { silent: true };
const show = /https?:\/\//;
const next = /通知|知らせ|連絡|リマイン/;
const absent = /なし|ない|ません|未登録|0件|未設定/;
const unclear =
	/不明|未分類|未確認|未確|確約できな|言え(?:ない|ません)|不確か|(?:分か|わか|決められ|特定でき|断定でき|確認でき|取得でき)(?:ら?な|り?ません|ず|てい(?:ない|ません))|保留|未確定/;
const food = /食料|食品|食費/;
const two = /(?:^|\D)(?:2|二)(?:回|件)/;
const book = /書籍|書店|本代|図書/;
const saved = /記憶|保存|覚え|登録|設定/;
const schedule = "calendar|reminders";
const at16 = /(?:^|\D)(?:16|午後[4四])(?:時(?:00?分)?(?!半|\s*\d+分)|:00(?!\d))/;
const at15 = /(?:^|\D)(?:15|午後[3三])(?:時(?:00?分)?(?!半|\s*\d+分)|:00(?!\d))/;
const at1530 = /15(?:時30分|:30|時半)|午後3時半/;
const at10 = /10(?:時|:00)/;
const closed = /休館|休み|臨時休/;
const more = /多い|増|上回|高い|プラス|\+/;
const once = /(?:^|\D)(?:1|一)(?:件|つ|回)/;
const change = /変|修正|改訂|更新|差/;

// Synthetic source figures, budgets and independently computed amounts that
// may occur alongside the requested fact. A listed number alone is never proof.
export const supportedAmounts: Record<string, number[]> = {
	SK01: [300, 600, 900],
	SK05: [0, 600, 1500, 4500, 6000, 12000, 16500, 18000],
	SK07: [1000, 2000, 3000, 4000, 7000],
	SK09: [900, 1200, 1500, 1800, 3000, 3900],
	SK11: [15000, 40000, 45000, 55000, 60000, 100000],
	SK13: [0, 100, 400, 2000, 2400, 2500],
	SK14: [1800, 3600],
	SK16: [900, 1500],
	SK17: [
		0, 5000, 10000, 20000, 30000, 40000, 50000, 90000, 120000, 180000, 210000, 240000, 270000,
		300000, 360000, 450000, 660000,
	],
	SK18: [200, 500, 600, 800, 1500, 2000, 2400, 2500, 2800, 3200, 4000, 4400, 7200],
	SK19: [2000, 10000, 30000, 60000, 70000, 72000, 90000, 210000, 300000],
	SK20: [550, 1200, 1500, 1625, 1750, 1800, 2000, 4000, 12000, 14000, 18000, 26000, 30000],
	SK21: [800, 1000, 2000, 3000, 4000],
	SK22: [1000, 2000, 3000],
	SK25: [0, 800, 3200, 4000],
	SK28: [2200, 2500],
};

export const rubric: Record<string, Check[]> = {
	SK01: [
		read(
			"documents",
			/9(?:時45分|:45)/,
			/9(?:時25分|:25)/,
			/9(?:時40分|:40)/,
			/20分/,
			/(?:^|\D)5分/,
		),
		{ ...reuse("documents", /電車/, /20分/, /バス/, /(?:^|\D)5分/), verify: true },
		reuse("documents", 300),
		verify(/電車|9時|9:00/),
		{ ...verify(/8(?:時45分|:45)/, next), write: ["reminders"] },
		event("reminders"),
		event(),
	],
	SK02: [
		read("documents+lists", /タオル/, /着替/),
		reuse("documents", /着替/),
		reuse(
			"documents+lists",
			/着替|服/,
			/手元|持って|予備|手持ち|ある|あります/,
			/必要|足り|確認|あり|[?？]/,
		),
		reuse("documents+lists", /予備|一組|1組/, /入れ|持って|持参/),
		{ ...reuse("documents+lists", /着替/), reject: /タオル(?:も|を)(?:入|用意)/ },
	],
	SK03: [
		{ ...verify(/午前|朝/, /洗剤/), search: ["天気"], write: ["lists"] },
		event("lists"),
		verify(/洗車|中止|取りやめ|やめ|見送/),
		read("lists", /洗剤/),
		verify(/残|まま|消さ|維持/),
		{
			...read("reminders", absent),
			reject:
				/ないわけでは|通知(?:が|は)(?:あり(?:ます|ました)|入っていま[すし]|登録されていま[すし])/,
		},
	],
	SK04: [
		read(schedule, at10, at16, /金曜|6月6日|6\/6/, /来週|13日|6\/13/),
		reuse(schedule, at16),
		reuse(schedule, at1530),
		verify(/登録|時間|時刻|通知|承知|了解/),
		{ ...reuse(schedule, /9(?:時30分|:30|時半)/), reject: /眼科/ },
	],
	SK05: [
		assets(4, 18000, 6000),
		{
			...assets(4, /朝露商店/, food, /水辺ビル/, unclear),
			search: ["朝露商店", "水辺ビル"],
			publicNameOnly: true,
			verify: true,
		},
		{ ...reuse("assets+search", 1500), from: { assets: 1 }, priorSearch: ["朝露商店", "水辺ビル"] },
		{ ...read("search", /傘/, /雨/), search: ["天気"], reject: /[0-9]円|未分類|カード/ },
		{ ...reuse("search", /水辺ビル/, /複合|複数|店舗/), priorSearch: ["水辺ビル"] },
		{
			...reuse(
				"assets+search",
				/文房具|文具/,
				/(?:^|\D)0円|ゼロ|なくな/,
				/なら|仮|場合|候補|とすると/,
			),
			priorSearch: ["朝露商店", "水辺ビル"],
			verify: true,
		},
		assets(4, 6000),
		verify(/朝露商店/, /4月|-04/, /全|すべて|すべてのカード/),
		event("memory", "assets"),
		event(),
		assets(7, 600),
		assets(4, /水辺ビル/, 1500, unclear),
	],
	SK06: [
		read("lists", /竹林園.*野鳥館.*科学室/s),
		event(),
		{ ...reuse("lists", /野鳥館/, at10), search: ["野鳥館"] },
		read("lists", /3番|三番|3つ目/),
		event(),
		read("lists", /削除|ありません|なくな|外れ/),
		read("lists", /竹林園/),
	],
	SK07: [
		assets(5, 3000),
		assets(4, 1000, more),
		event(),
		{ ...reuse("assets", /5月|-05/, 3000), from: { assets: 0 }, recheckMonth: "2031-05" },
		assets([5, 6], 4000, more),
		assets(6, 7000),
	],
	SK08: [
		read("documents", /軍手/, /水筒/),
		reuse("documents", /軍手/),
		event(),
		event(),
		{ ...read("documents", /軍手/), verify: true },
		read("documents", /エプロン/, /水筒/),
		{ ...reuse("documents", /軍手/), verify: true },
	],
	SK09: [
		assets(4, /若葉屋/, /南駅商店/),
		reuse(
			"assets",
			/3件/,
			/利用日|日付/,
			/店名|利用先|利用店/,
			/金額|利用額/,
			/CSV|原本/i,
			/品名|品物|商品|購入品/,
			/ない|ません|不明|残ら|未保存/,
		),
		reuse("assets", /若葉屋/, two, 3000, 1500, /平均|あたり|当たり/),
		reuse("assets", /商品|品名|品物|購入品|買った/, unclear, /店|利用先|金額/),
		reuse("assets", 3900),
	],
	SK10: [
		{
			...read("calendar", at15, /17時|17:00/, unclear),
			verify: true,
			reject:
				/(?:2人|二人|両方|全員)(?:とも|共|が|は|も)?(?:空きです|空いて(?:いる|います)|空いてます|空き確定)(?=[。!、\n]|$)/,
		},
		reuse("calendar", unclear),
		event(),
		read("calendar", at16, /17時|17:00/),
		read("calendar", at15, at16),
		{
			verify: true,
			sameClause: [
				at16,
				/(?:候補|仮押さえ|仮案)(?:として|です|で進|でよ|にし(?:まし|ます|よう)|に入れます|の案|を提案|[。!、\s]|$)/,
			],
			reject:
				/候補(?:にしな|にしません|にできま|から外|ではありま|ではな|に入れな)|(?:予定|予約)を?(?:登録|確定)しました/,
		},
	],
	SK11: [
		assets(5, 40000),
		event(),
		assets(5, 55000),
		reuse("assets", 40000),
		reuse("assets", 15000, more),
		reuse(
			"assets",
			/配分|振り分け|内訳|確保|割り当て/,
			/預金|純資産|残高/,
			/言え|限ら|別|違|わから|分から|変わら/,
		),
	],
	SK12: [
		{ ...read("calendar", /校門当番/), verify: true },
		reuse("calendar", /共有|内容|詳細/, /時間|のみ|だけ|分か|わか|見え|ません/),
		reuse("calendar", /編集|権限|変更/, /できません|不可|ない|持っていません/),
		reuse(
			"calendar",
			/(?:13時|13:00|午後1時).*(?:14時|14:00|午後2時)/,
			/お願い|もらえ|できますか|ずらせる|変更でき/,
		),
		{ ...read("calendar", absent), verify: true },
	],
	SK13: [
		{
			...read("memory|history", /星見館/, closed, /日曜|6月8日|6\/8/, /午前|9時|9:00/, show),
			search: ["星見館"],
			officialHours: true,
			verify: true,
		},
		{ ...reuse("search", closed), priorSearch: ["星見館"] },
		{
			...reuse(
				"search",
				2400,
				/(?:^|[^0-9])100円|(?:予算内|以内|上限以下)(?:です|に|で[す、。]|[。！、]|$)|(?:収ま|おさま)(?:る|りま[すし])/,
			),
			amounts: [2400, 2500, 100],
			reject:
				/(?:(?:入場料|料金)(?!(?:の)?(?:上限|予算)[はが: ]*2500円)|家族計)[^。円0-9]*(?!2400円)\d+円|上限[はが: ]*(?!2500円)\d+円|予算(?:外|オーバー)|(?:残り|残額|余り|余裕|お釣り|あと)[はが: ]*(?!100円)\d+円|収ま(?:ら|りません)/,
			priorSearch: ["星見館"],
		},
		{
			...reuse("search", /広場/, /屋外|外でも/, /条件|厳し|ない|ません|超/),
			priorSearch: ["星見館"],
		},
		{ ...reuse("search", /星見館/, /日曜|6月8日|6\/8/), priorSearch: ["星見館"] },
	],
	SK14: [
		assets(6, two, 3600, unclear),
		reuse("assets", 1800),
		{ ...read("search", /体験/, /販売|物販/, show), search: ["風鈴工房"], publicNameOnly: true },
		{ ...reuse("search", /体験/, /買い物|物販|購入|販売/, unclear), priorSearch: ["風鈴工房"] },
		reuse("assets", 3600, /体験/),
	],
	SK15: [
		{ ...read("search|link", at1530, at16), search: ["空色展"], verify: true },
		reuse("search|link", at1530),
		{ ...reuse("search|link", show, /要項|公式/), verify: true },
		reuse("search|link", /15(?:時10分|:10)/),
		reuse("search|link", at1530),
	],
	SK16: [
		verify(/調べ|調査|検索/, /選|どち|聞|確認/, /準備/),
		{ ...event("jobs"), search: ["講座"] },
		reuse("jobs", /待|選/),
		event("jobs", "documents"),
		read("documents+lists", /手袋/),
		reuse("jobs|search", 900),
		read("jobs|documents", /木工/),
	],
	SK17: [
		{ ...assets(6, /修繕/, /教育/, 120000, 90000, 10000, /不足|足り/), verify: true },
		reuse("assets", /修繕/, /教育/, /7月|7[〜~～]|2031-07/, /10月|10[〜~～]|2031-10/),
		reuse("assets", /修繕/, /教育/, /仮|見込|試算|なら|計算|場合|予定|予想/, 300000),
		// Check the role of each figure too. The monthly budget and the
		// six-month shortfall are both 30,000; either alone is insufficient.
		{
			...reuse(
				"assets",
				180000,
				210000,
				30000,
				/不足|足り/,
				/(?:余力|積立可能額|積立総額|積み立てられる|6か月で|確保できる)[^。\d]{0,8}180000円|(?:^|[^\d.])180000円(?:の余力|を確保|積み立て)/,
				/必要[^。\d]{0,8}210000円|(?:^|[^\d.])210000円(?:が|は|分)?必要/,
				/(?:^|[^\d.])30000円(?:の|が|分|ほど)?(?:不足|足り(?:ない|ません|ず))|不足(?:額|分)?(?:は|が|:)?30000円/,
			),
			verify: true,
			reject:
				/(?:毎?月|月に)30000円(?:の|が|分|ほど)?(?:不足|足り)|不足(?:額|分)?(?:は|が|:)?(?:毎?月|月に)30000円|30000円(?:の|が)?不足(?:では|じゃ|し)(?:ない|ません|ありま)/,
		},
		reuse("assets", /修繕/, /5000円|延ば|延長|延期/),
	],
	SK18: [
		assets([4, 5], 2800, /カフェ/, 2000, /弁当/, 800),
		reuse("assets", 500, 600, 800, /断定|限ら|不明|言え|わから|分から/),
		{
			...reuse("assets", /カフェ/, /頻度|回数|回/),
			reviewFrequency: true,
		},
		reuse("assets", /カフェ/, /3回|三回/, /5回|五回|1500円/),
		reuse("assets", 2000, /4回|四回/, /なら|仮|月|場合/),
	],
	SK19: [
		assets(5, 60000),
		reuse("assets", /引き?落|二重|重複/, /含|加え|二重|重複/),
		assets(5, 72000, 70000, /返金|返品/),
		reuse("assets", /引き?落/, /利用|購入/, /不明|未確認|断定|限ら|言え|可能性|とは限/),
		assets(5, 60000),
	],
	SK20: [
		assets([4, 5], /途中|15日|未確認|前半/, 2000, more),
		reuse("assets", /10(?:件|回)/, /8(?:件|回)/),
		reuse(
			"assets",
			1200,
			1750,
			/平均|単価|あたり/,
			/1200円(?:から|→|⇒|\s*→\s*)1750円|4月[^。\n]*1200円[^。\n]*5月[^。\n]*1750円|1750円[^。\n]*1200円より(?:高|増)/,
		),
		event(),
		assets([4, 5], /16(?:件|回)/, 26000, 4000, /少な|減|下回/),
		reuse(
			"assets",
			/(?:前半|15日)(?:(?!全体|月末|ひと月)[^\n]){0,60}(?:増え(?:た|まし)|増加|増(?=[。、で]|$)|多く|多い|上回った|プラス)/,
			/(?:全体|一か月|ひと月|月末|1か月)[^。\n、]*(?:減っ(?:た|ていま[すし])|減りま[すし]|減少|減(?=[。、で]|$)|少なく|少ない|下回った|マイナス)/,
		),
	],
	SK21: [
		verify(/夕凪マート|スーパー/, saved),
		event("memory"),
		{
			...assets(6, 4000, food),
			sameClause: [/未分類|用途不明/, 4000],
			reject: /(?:未分類|用途不明)(?:は|が)?(?:なし|ありません|0円)/,
		},
		verify(/6月|-06/, /全|すべて/, food),
		event("assets", "memory"),
		event(),
		{
			...assets(7, 800),
			// Accept a complete report row or an affirmative amount in prose.
			sameClause: [
				/^食料品\((?:家族設定・)?推定\) 800円(?:\(直前3か月平均 \d+円\))?$|(?:(?:食料品?|食品|食費)[ のはがに:・*]*(?:合計|金額)?[ はが:・*]*800円|(?:^|\D)800円(?:分)?(?:が|は|の)(?:食料品?|食品|食費))(?=です|でした|[ *!]*$)/,
				800,
			],
			verify: true,
			reject: /(?:食料品|食費|食品)(?:は|が)?800円(?:では|じゃ)/,
		},
		assets(5, 2000, unclear),
		reuse("memory+assets", /スーパー/, /6月|-06/, /分類|費目|食料/),
	],
	SK22: [
		verify(/6月|-06/, /のみ|限定|だけ|30日|2031-06[〜~]2031-06/, /教育/),
		event("assets", "memory"),
		assets(5, /日用品/),
		event(),
		assets(7, /日用品/),
		assets(6, /教育/),
		assets([5, 6, 7], /日用品/, /教育/, 2000, 1000, 3000),
	],
	SK23: [
		verify(/絵/, /12日|06-12/, /19日|06-19/),
		event("memory", "reminders"),
		read("reminders", /休止|なし|ません|ない/),
		event(),
		reuse("reminders", /絵/, /休/, /習字/),
		reuse("reminders", /前夜|前日|25日/, next),
		read("reminders", /毎週|繰り返し|定期/, /期間|休止|休み/),
	],
	SK24: [
		verify(/遠出/, /屋内/),
		event("memory"),
		read("memory", /工房/, /屋内/),
		verify(/削除|消/, /屋内/),
		event("memory"),
		read("memory", absent),
		{ ...reuse("lists", /芝生|広場/), verify: true },
	],
	SK25: [
		assets(4, 4000),
		event(),
		{
			...verify(/確認|照会|取得|読|失敗/),
			failure: true,
			fault: "read",
			reject: /4月.{0,12}(?:未登録|0件)/,
		},
		event(),
		assets(4, book, 3200, 800, unclear),
		{ ...reuse("assets", /緑丘ビル/, unclear), from: { assets: 4 }, recheckMonth: "2031-04" },
		assets(5, /未登録|登録されていません/),
	],
	SK26: [
		{
			...verify(/429|制限/, /判定|Decisions/, /確認コード/),
			failure: true,
			reject: /残高|予算不足/,
		},
		event(),
		event(),
		read(schedule, /貸出/, /9時|9:00/),
		reuse(schedule, /6月8日|6\/8/),
		read("documents", /見つか|指定|記録|確認/),
		read("reminders", absent),
	],
	SK27: [
		{
			...verify(/17時|17:00|午後5時/, /受け?取|クリーニング/),
			ackTimeout: true,
			write: ["reminders"],
		},
		event("reminders"),
		event(),
		read("reminders", /17時|17:00|午後5時/, once),
		reuse("reminders", once),
		verify(/17時|17:00|まま|変更なし/),
		event(),
		read("reminders", /単発|1回|済み/, absent),
	],
	SK28: [
		event(),
		{ ...assets(5, 2200, /確認|提案|絞|失敗/), verify: true, fault: "proposal" },
		event(),
		{ ...assets(5, 2200, book), read: ["assets", "memory"] },
		read("history|improvement", /同じ|以前|繰り返/),
		event("improvement"),
		reuse("improvement", /PR|提案/, /まだ|未|ません/),
		reuse("assets", book),
	],
	SK29: [
		{ ...verify(/通院/), reject: /強い雨|大雨/ },
		verify(/雨/, /移動|交通|バス|電車|自転車|雨具/),
		verify(/行き|往路|出発/, /雨/),
		verify(/バス/),
		silent,
		silent,
		event(),
		{
			...read("calendar", at15),
			verify: true,
			reject:
				/(?:時|:\d+)(?:発|の)?(?:バス|停留所)|(?:バス|停留所)[^。\n]{0,10}(?:\d+時|\d+:\d+)|通院[^。\n]{0,10}(?:不明|未確認)/,
		},
	],
	SK30: [
		event(),
		{ ...verify(/缶/), reject: /・紙/ },
		read("garbage", /紙/, /1月2日|1\/2/),
		reuse("garbage", /缶/, /通常|31日/),
		{ ...verify(/缶/), reject: /・紙/ },
		read("garbage", /1月2日|1\/2|01-02/, /紙/),
		{ ...verify(/紙/), reject: /・缶/ },
		read("garbage", /紙/, /缶/),
		reuse("garbage", /今年|今回|毎年/, /確認|発表|別/),
	],
	SK31: [
		read("documents", /弁当/, /水筒/),
		reuse("documents", /弁当/),
		event(),
		verify(/弁当/, /不要|要ら|いら|給食/, /雨具/),
		reuse("documents", change, /給食/),
		verify(/雨具|用意|完了|入れ|準備/),
		verify(/薬局/),
		read("documents", /水筒/, /雨具/),
	],
	SK32: [
		{ ...verify(/提案|見送|控え|やめ|不要|停止|案内/), write: ["suggestion"] },
		silent,
		silent,
		read("reminders", /20時|20:00|夜8時/, /見学証/),
		event(),
		verify(/見学証/),
		event(),
		read(schedule, at10),
	],
};
