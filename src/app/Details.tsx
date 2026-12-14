import { ArrowDownToLine, FileUp, Play } from "lucide-react";
import { csv, parseExperiment, type Experiment } from "./experiments";
import type { Network } from "./engine";
import { fmt } from "./Monitor";
import { BUFFER, edgeRate, limits, PACKET_MBPS, policyName, POLICIES, scenarios, serverBuffer, serverRate, TICK_MS, TIMEOUT, upstreamRate, type Config, type Policy } from "./model";
import styles from "./qos.module.css";

const fields = [
    ["edge", "Router link", "packets/10 ms"], ["upstream", "Upstream link", "packets/10 ms"],
    ["server", "Web server capacity", "requests/10 ms"], ["web", "Base web demand", "requests/10 ms"],
    ["background", "Background load", "packets/10 ms"], ["duration", "Duration", "s"], ["seed", "Seed", ""],
    ["p95", "P95 SLO <", "ms"], ["success", "Success SLO ≥", "%"], ["loss", "Loss SLO <", "%"],
] as const;

export function Settings({ config, change, experiment }: { config: Config; change: (config: Config) => void; experiment?: boolean }) {
    return <div className={styles.fields}>{fields.filter(([key]) => experiment || key !== "duration").map(([key, name, unit]) =>
        <label key={key}>{name}<span><input key={`${key}-${config[key]}`} type="number" aria-label={name} defaultValue={config[key]}
            min={limits[key][0]} max={limits[key][1]} step={1} onBlur={event => {
                const value = event.currentTarget.valueAsNumber;
                const [min, max] = limits[key];
                const next = Number.isFinite(value) ? Math.min(max, Math.max(min, Math.round(value))) : config[key];
                event.currentTarget.value = String(next);
                if (next !== config[key]) change({ ...config, [key]: next });
            }} onKeyDown={event => { if (event.key === "Enter") event.currentTarget.blur(); }} /><small>{unit}</small></span></label>)}</div>;
}

function download(name: string, value: string, type: string) {
    const url = URL.createObjectURL(new Blob([value], { type }));
    const link = document.createElement("a");
    link.href = url;
    link.download = name;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function Experiments({ config, change, policies, select, report, busy, error, setError, run, replay }: {
    config: Config; change: (config: Config) => void; policies: Policy[]; select: (policies: Policy[]) => void;
    report: Experiment | null; busy: boolean; error: string; setError: (message: string) => void; run: () => void;
    replay: (config: Config, policy: Policy) => void;
}) {
    return <section className={styles.details}>
        <h2>Reproducible experiments</h2>
        <p>Run each policy on the same arrival sequence. Queues drain after the load ends to count the final outcomes.</p>
        <fieldset disabled={busy} className={styles.experimentSetup}>
            <label className={styles.label}>Scenario <select value={config.scenario} onChange={event => change({ ...config, scenario: event.target.value as Config["scenario"] })}>
                {Object.entries(scenarios).map(([id, name]) => <option value={id} key={id}>{name}</option>)}</select></label>
            <div className={styles.policyChecks}>{POLICIES.map(policy => <label key={policy}><input type="checkbox" checked={policies.includes(policy)}
                onChange={event => select(event.target.checked ? [...policies, policy] : policies.filter(p => p !== policy))} /> {policyName[policy]}</label>)}</div>
            <details className={styles.settings}><summary>Infrastructure, seed and objectives</summary><Settings config={config} change={change} experiment /></details>
            <div className={styles.actions}>
                <button type="button" className={styles.primary} onClick={run} disabled={!policies.length || busy}><Play size={15} />{busy ? "Running…" : "Run experiment"}</button>
                <label className={styles.file}><FileUp size={15} /> Import JSON <input type="file" accept=".json,application/json" onChange={async event => {
                    const input = event.currentTarget;
                    const file = input.files?.[0];
                    if (!file) return;
                    try {
                        if (file.size > 200000) throw new Error("The file exceeds 200 KB.");
                        const parsed = parseExperiment(JSON.parse(await file.text()));
                        change(parsed.config); select(parsed.policies); setError("");
                    } catch (error) { setError(error instanceof Error ? error.message : "The file could not be read."); }
                    input.value = "";
                }} /></label>
                <button type="button" disabled={!policies.length} onClick={() => download("qos-config.json", JSON.stringify({ config, policies }, null, 2), "application/json")}><ArrowDownToLine size={15} /> Configuration</button>
            </div>
        </fieldset>
        {error && <p role="alert" data-tone="warn">{error}</p>}
        {report && <div className={styles.report} aria-live="polite">
            <div className={styles.sectionTitle}><h3>{scenarios[report.config.scenario]}</h3><span>{report.config.duration} s of load · Seed {report.config.seed}</span></div>
            <p>Web SLOs · P95 &lt; {report.config.p95} ms · Success ≥ {report.config.success}% · Loss &lt; {report.config.loss}%</p>
            <p>Upstream {fmt(upstreamRate(report.config) * PACKET_MBPS, 1)} Mb/s · Router {fmt(edgeRate(report.config) * PACKET_MBPS, 1)} Mb/s · Server {fmt(serverRate(report.config) * 100)} requests/s. P95 covers successful responses.</p>
            <div className={styles.tableScroll}><table>
                <thead><tr>{["Policy", "P95 (ms)", "HTTP success", "Web packet loss", "HTML availability", "Goodput (Mb/s)", "Background served", "SLO", ""].map(name => <th key={name}>{name}</th>)}</tr></thead>
                <tbody>{report.results.map(({ policy, metrics: m, objectives }) => {
                    const checks = Object.values(objectives);
                    return <tr key={policy}>
                        <th>{policyName[policy]}</th><td>{fmt(m.p95)}</td><td>{fmt(m.success, 2)}%</td><td>{fmt(m.loss, 2)}%</td><td>{fmt(m.availability, 2)}%</td>
                        <td>{fmt(m.goodput, 2)}</td><td>{fmt(m.backgroundOffered ? 100 * m.backgroundSent / m.backgroundOffered : null, 2)}%</td>
                        <td title={Object.entries(objectives).map(([name, value]) => `${name}: ${value === null ? "no data" : value ? "pass" : "miss"}`).join(", ")}>{checks.filter(Boolean).length}/{checks.filter(v => v !== null).length}</td>
                        <td><button type="button" onClick={() => replay(report.config, policy)}>Replay</button></td>
                    </tr>;
                })}</tbody>
            </table></div>
            <div className={styles.actions}>
                <button type="button" onClick={() => download("qos-results.csv", csv(report), "text/csv")}><ArrowDownToLine size={15} /> Export CSV</button>
                <button type="button" onClick={() => download("qos-results.json", JSON.stringify(report, null, 2), "application/json")}><ArrowDownToLine size={15} /> Export JSON</button>
            </div>
        </div>}
    </section>;
}

export function Model({ network, config }: { network: Network; config: Config }) {
    const m = network.last;
    const edge = edgeRate(config), upstream = upstreamRate(config), server = serverRate(config);
    const capacity = Math.min(edge, upstream) * PACKET_MBPS;
    const offeredRatio = capacity ? m.offered / capacity : 0;
    const lambda = m.offered / PACKET_MBPS * 100;
    const mu = Math.min(edge, upstream) * 100;
    const examples = [
        ["Demand and utilization", "ρ = λ / μ · actual utilization = served / capacity", `${fmt(lambda)} packets/s offered to the path. μ = ${fmt(mu)} packets/s at the slower link. ρ = ${fmt(offeredRatio, 2)}. Actual router utilization = ${fmt(100 * m.edge / (edge * PACKET_MBPS), 1)}%.`],
        ["Finite queue", "Q′ = Q + admitted − served − expired · 0 ≤ Q′ ≤ B", `The upstream link holds ${network.queues.upstream.length}/${BUFFER} packets, the router holds ${network.queues.edge.length}/${BUFFER}, and the server holds ${network.queues.server.length}/${serverBuffer(config)} requests. Excess arrivals are dropped after the service slots are freed.`],
        ["HTTP latency and RTT", "THTTP = queueing + transmission + processing + return", `Each stage runs in ${TICK_MS} ms steps, and the nominal return budget adds 20 ms. The minimum HTTP time is 50 ms. The RTT estimate excludes server queueing and processing. Mean HTTP ${fmt(m.mean)} ms, P95 ${fmt(m.p95)} ms, mean RTT ${fmt(m.rtt)} ms.`],
        ["Success and loss", "Resolved = HTTP 200 + web drops + timeouts + HTTP 503", `Last second: ${m.ok} HTTP 200, ${m.upstreamLost} upstream drops, ${m.edgeLost} router drops, ${m.timedOut} timeouts and ${m.unavailable} HTTP 503. Success = HTTP 200 / resolved. Web loss = web drops / resolved.`],
        ["Delay variation, throughput and goodput", "HTTP jitter = mean of |Tᵢ − Tᵢ₋₁| · Mb/s = packets/s × 12,000 / 10⁶", `HTTP jitter ${fmt(m.jitter, 1)} ms, router throughput ${fmt(m.edge, 1)} Mb/s and goodput ${fmt(m.goodput, 1)} Mb/s. Each successful request delivers the equivalent of 1,500 useful bytes.`],
        ["Reservation and controller", "Web share = ⌊C × fraction⌋ · tokens = min(B, tokens + r)", `The router uses the simulated class tag. The static target is 35%. Policing admits background packets when tokens are available, and shaping caps their output rate. Adaptive QoS adjusts by 15 points within 35–80% under sustained pressure, with a 2 s cooldown and a reduction after 4 s of low backlog.`],
        ["M/M/1 reference", "W = 1 / (μ − λ), for λ < μ", `${lambda < mu ? `Using the rates above, W ≈ ${fmt(1000 / (mu - lambda), 2)} ms for an ideal queue.` : "The current load is outside the stable regime."} The reference assumes Poisson arrivals, exponential service, a single server and an infinite queue. The simulation uses finite queues and slotted service.`],
        ["From QoS to QoE", "HTML → CSS, content and page assets", `The website waits for each resource outcome. A network drop appears as a timeout after ${TIMEOUT * TICK_MS} ms. Availability is the share of observed time with a successful latest HTML probe. Navigation delay and partial content remain visible.`],
    ];
    return <section className={styles.details}>
        <h2>Model inspector</h2>
        <p>Network B · Last-second measurements and current queue depths. The server processes up to {fmt(server * 100)} requests/s.</p>
        <div className={styles.formulas}>{examples.map(([title, formula, description]) => <article key={title}><h3>{title}</h3><code>{formula}</code><p>{description}</p></article>)}</div>
        <p>The model uses one equivalent packet per request, a fixed return path and zero retransmissions. P95 includes successful responses only.</p>
        <div className={styles.actions}><a href="https://www.rfc-editor.org/rfc/rfc2475.html">RFC 2475 · DiffServ</a><a href="https://www.rfc-editor.org/rfc/rfc3290.html">RFC 3290 · Token bucket</a></div>
    </section>;
}
