import { Network } from "./engine";
import { defaults, limits, POLICIES, policyName, scenarios, slo, TIMEOUT, workload, type Config, type Policy } from "./model";

export type Result = { policy: Policy; metrics: ReturnType<Network["result"]>; objectives: ReturnType<typeof slo> };
export type Experiment = { config: Config; results: Result[] };

export async function experiment(config: Config, policies: Policy[], yieldFrame: () => Promise<void> = async () => {}) {
    const networks = policies.map(policy => new Network(policy, true));
    const ticks = config.duration * 100;
    for (let t = 0; t <= ticks + TIMEOUT; t++) {
        if (t === ticks) networks.forEach(network => network.endLoad());
        const arrivals = t < ticks ? workload(t, config) : [];
        networks.forEach(network => network.step(arrivals, config));
        if (t % 100 === 0) await yieldFrame();
    }
    return { config, results: networks.map(network => {
        const metrics = network.result();
        return { policy: network.policy, metrics, objectives: slo(metrics, config) };
    }) } satisfies Experiment;
}

export function parseExperiment(data: unknown): { config: Config; policies: Policy[] } {
    if (!data || typeof data !== "object" || !("config" in data) || !data.config || typeof data.config !== "object") {
        throw new Error("The file must include a simulator configuration.");
    }
    const input = data.config as Record<string, unknown>;
    const config = { ...defaults };
    if (typeof input.scenario !== "string" || !Object.hasOwn(scenarios, input.scenario)) throw new Error("Unknown scenario.");
    config.scenario = input.scenario as Config["scenario"];
    for (const key of Object.keys(limits) as (keyof typeof limits)[]) {
        const value = input[key];
        const [min, max] = limits[key];
        if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) throw new Error(`Value out of range for ${key}.`);
        config[key] = value;
    }
    const policies = "policies" in data ? data.policies : "results" in data && Array.isArray(data.results)
        ? data.results.map(row => row?.policy) : null;
    if (!Array.isArray(policies) || !policies.length || policies.some(policy => !POLICIES.includes(policy))) throw new Error("Select at least one valid policy.");
    return { config, policies: [...new Set(policies)] };
}

export function csv(report: Experiment) {
    const { scenario, seed, duration, edge, upstream, server, background, web, p95, success, loss } = report.config;
    const rows = report.results.map(({ policy, metrics: m, objectives }) => [
        scenario, seed, duration, edge, upstream, server, web, background, p95, success, loss,
        policyName[policy], m.count, m.ok, m.success, m.p95, m.mean,
        m.rtt, m.jitter, m.loss, m.upstreamLost, m.edgeLost, m.timedOut, m.unavailable, m.availability, m.goodput,
        m.backgroundOffered, m.backgroundSent, m.policed, objectives.latency, objectives.success, objectives.loss,
    ]);
    const header = "scenario,seed,duration_s,edge_slots,upstream_slots,server_slots,base_web_jobs,background_jobs,slo_p95_ms,slo_success_pct,slo_loss_pct,policy,http_requests,http_ok,http_success_pct,p95_ms,mean_ms,rtt_ms,jitter_http_ms,web_packet_loss_pct,web_upstream_drops,web_edge_drops,timeouts,http_503,availability_pct,goodput_mbps,background_offered,background_served,policed,slo_p95,slo_success,slo_loss";
    return [header, ...rows.map(row => row.join(","))].join("\n") + "\n";
}
