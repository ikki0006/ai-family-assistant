export function publicPageUrl(value: string, resource?: string): boolean {
	try {
		const url = new URL(value);
		const host = url.hostname.toLowerCase().replace(/\.$/, "");
		return (
			value.length <= 2000 &&
			["https:", "http:"].includes(url.protocol) &&
			!url.username &&
			!url.password &&
			(!resource || host !== new URL(resource).hostname) &&
			!/(?:^|\/)(?:mcp|oauth\d*|login|signin|auth|callback|authorize|cdn-cgi)(?:\/|$)/i.test(
				decodeURIComponent(url.pathname),
			) &&
			!decodeURIComponent(url.hash).includes("=") &&
			(!url.port || ["80", "443"].includes(url.port)) &&
			host.includes(".") &&
			!host.includes(":") &&
			!/^[\d.]+$/.test(host) &&
			!/(^|\.)(localhost|local|internal|test|invalid|onion)$/.test(host) &&
			![...url.searchParams.keys()].some((k) =>
				/^(?:code|state|key|session|sid|sig|auth|access|jwt)$|token|secret|password|signature|credential|api.?key/i.test(
					k,
				),
			)
		);
	} catch {
		return false;
	}
}
