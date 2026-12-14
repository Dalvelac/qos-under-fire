export const TICK_MS = 10;
export const PACKET_BYTES = 1500;
export const PACKET_MBPS = PACKET_BYTES * 8 / TICK_MS / 1000;
export const TIMEOUT = 36;
export const RETURN = 2;
export const BUFFER = 220;
export const POLICIES = ["fifo", "static", "adaptive", "priority", "roundRobin"] as const;
export type Policy = typeof POLICIES[number];
export const policyName: Record<Policy, string> = {
    fifo: "FIFO", static: "Static QoS", adaptive: "Adaptive QoS", priority: "Strict priority", roundRobin: "Round robin",
};

export const scenarios = {
    normal: "A · Normal operation",
    congestion: "B · Unprotected congestion",
    protected: "C · Service protection",
    upstream: "D · Upstream saturation",
    ramp: "Gradual load", burst: "Intermittent bursts", server: "Server saturation",
    connections: "Connection limit", mixed: "Mixed load", recovery: "Congestion and recovery",
};
export type Scenario = keyof typeof scenarios;
export type Config = {
    scenario: Scenario; edge: number; upstream: number; server: number; web: number;
    background: number; duration: number; seed: number; p95: number; success: number; loss: number;
};
export const defaults: Config = {
    scenario: "normal", edge: 18, upstream: 75, server: 20, web: 6, background: 34,
    duration: 16, seed: 42, p95: 200, success: 99, loss: 1,
};
export const limits = {
    edge: [5, 50], upstream: [5, 100], server: [2, 60], web: [0, 20], background: [0, 100],
    duration: [5, 60], seed: [0, 4294967295], p95: [20, 1000], success: [0, 100], loss: [0, 100],
} as const;
export const percent = (count: number, total: number) => total ? 100 * count / total : null;
export const p95 = (values: number[]) => values.length ? [...values].sort((a, b) => a - b)[Math.ceil(values.length * .95) - 1] : null;
export const mean = (values: number[]) => values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
export const edgeRate = (config: Config) => config.scenario === "upstream" ? config.upstream : config.edge;
export const upstreamRate = (config: Config) => config.scenario === "upstream" ? config.edge : config.upstream;
export const serverRate = (config: Config) => ["server", "mixed"].includes(config.scenario) ? Math.min(4, config.server) : config.server;
export const serverBuffer = (config: Config) => config.scenario === "connections" ? 3 : 120;

// Common random numbers. Every policy receives the same shuffled list for a given seed and tick.
export function workload(tick: number, config: Config) {
    let state = (config.seed ^ Math.imul(tick + 1, 0x9e3779b9)) >>> 0;
    const random = () => {
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
        return state / 4294967296;
    };
    const t = tick / 100;
    // The short legitimate peaks are independent of secondary traffic.
    const web = Math.max(0, config.web + (config.web > 0 && t % 6 >= 2 && t % 6 < 3.8 ? 7 : 0)
        + (config.web > 0 ? Math.floor(random() * 5) - 2 : 0));
    const intensity = config.background;
    const rates: Record<Scenario, number> = {
        normal: intensity * .12, congestion: intensity, protected: intensity, upstream: intensity,
        ramp: intensity * Math.min(1, .12 + t / 12), burst: t % 6 < 2 ? intensity * 1.65 : intensity * .12,
        server: intensity * .12, connections: intensity * .12, mixed: intensity,
        recovery: t >= 3 && t < 10 ? intensity : intensity * .12,
    };
    const background = Math.max(0, Math.round(rates[config.scenario] * (.85 + .3 * random())));
    const arrivals = Array.from({ length: web + background }, (_, n) => n < web);
    for (let i = arrivals.length - 1; i > 0; i--) {
        const j = Math.floor(random() * (i + 1));
        [arrivals[i], arrivals[j]] = [arrivals[j], arrivals[i]];
    }
    return arrivals;
}

export function tokenBucket(tokens: number, rate: number, depth: number, demand: number) {
    const available = Math.min(depth, tokens + rate);
    const admitted = Math.min(available, demand);
    return { admitted, tokens: available - admitted };
}

export function slo(metrics: { p95: number | null; success: number | null; loss: number | null }, config: Config) {
    return {
        latency: metrics.p95 === null ? null : metrics.p95 < config.p95,
        success: metrics.success === null ? null : metrics.success >= config.success,
        loss: metrics.loss === null ? null : metrics.loss < config.loss,
    };
}
