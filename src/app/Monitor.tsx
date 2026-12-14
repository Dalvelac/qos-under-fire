import Image from "next/image";
import { ArrowRight, Clock3, Network as NetworkIcon, RefreshCw, Router, Server, Users, Waves } from "lucide-react";
import { useEffect, useRef, useState, type CSSProperties } from "react";
import { resourcePending, type Metrics, type Network, type Page, type Sample, type Visit } from "./engine";
import { BUFFER, edgeRate, PACKET_MBPS, policyName, serverBuffer, serverRate, slo, TICK_MS, TIMEOUT, upstreamRate, type Config } from "./model";
import styles from "./qos.module.css";

export const fmt = (n: number | null, decimals = 0) => n === null ? "—" : n.toLocaleString("en-US", { maximumFractionDigits: decimals, minimumFractionDigits: decimals });
const unit = (capacity: number) => `${fmt(capacity * PACKET_MBPS, 1)} Mb/s`;
const sloLabel = (passes: boolean | null) => passes === null ? undefined : passes ? "SLO met" : "SLO missed";

export type Node = "clients" | "background" | "upstream" | "edge" | "server";
export function Topology({ network, config, selected, select, running }: {
    network: Network; config: Config; selected: Node; select: (node: Node) => void; running: boolean;
}) {
    const m = network.last;
    const upstream = upstreamRate(config), edge = edgeRate(config), server = serverRate(config);
    const u = m.upstream / (upstream * PACKET_MBPS), e = m.edge / (edge * PACKET_MBPS), s = m.served / (server * 100);
    const reservation = network.reservation(config);
    const utilization = (value: number) => network.history.length ? `${fmt(value * 100)}%` : "—";
    const nodes = {
        clients: { name: "Web users", Icon: Users, sub: `${fmt(config.web * 100)} req/s base`, note: "Web requests include periodic bursts. The test pages use requests from this class." },
        background: { name: "Synthetic load", Icon: Waves, sub: `${fmt(Math.max(0, m.offered - (m.count * PACKET_MBPS / 100)), 1)} Mb/s offered`, note: "Background traffic uses link capacity and exits before the server." },
        upstream: { name: "Upstream link", Icon: NetworkIcon, sub: `${utilization(u)} · ${unit(upstream)}`, note: `FIFO queue ${network.queues.upstream.length}/${BUFFER} packets | ${fmt(m.upstreamLost)} web drops in the last second.` },
        edge: { name: "QoS router", Icon: Router, sub: `${utilization(e)} · ${unit(edge)}`, note: `${policyName[network.policy]} | Queue ${network.queues.edge.length}/${BUFFER} packets | ${reservation === null ? "No reservation" : `Web share ${fmt(reservation, 1)}% per interval`} | ${fmt(m.policed)} policed drops/s.` },
        server: { name: "Web server", Icon: Server, sub: `${utilization(s)} · ${fmt(server * 100)} req/s`, note: `Queue ${network.queues.server.length}/${serverBuffer(config)} requests | ${fmt(m.served)} processed/s | ${fmt(m.unavailable)} HTTP 503 in the last second.` },
    };
    const usage = { clients: 0, background: 0, upstream: u, edge: e, server: s };
    const node = (id: Node) => {
        const { Icon, name, sub } = nodes[id];
        return <button type="button" className={styles.node} data-active={id === selected} data-pressure={usage[id] >= .9}
            data-class={id} aria-pressed={id === selected} onClick={() => select(id)}>
            <Icon size={17} className={styles.nodeIcon} aria-hidden="true" />
            <span><strong>{name}</strong><small>{sub}</small></span>
            {id !== "clients" && id !== "background" && <span className={styles.loadTrack} aria-hidden="true"><i style={{ width: `${Math.min(1, usage[id]) * 100}%` }} /></span>}
        </button>;
    };
    const flow = (level: number) => <span aria-hidden="true" className={styles.flow} data-moving={running && level > 0}
        style={{ "--flow-speed": `${1.9 - Math.min(1, level)}s` } as CSSProperties}><ArrowRight size={13} /></span>;
    return <section className={styles.topology} aria-label="Topology">
        <div className={styles.sectionTitle}><h2>Network B topology</h2><span className={styles.muted}>Utilization and capacity</span></div>
        <div className={styles.path}>
            <div className={styles.sources}>{node("clients")}{node("background")}</div>
            {flow(u)}{node("upstream")}{flow(u)}{node("edge")}{flow(e)}{node("server")}
        </div>
        <div className={styles.nodeDetail}><strong>{nodes[selected].name}</strong><span>{nodes[selected].note}</span></div>
    </section>;
}

const pages: Record<Page, string> = { home: "Home", projects: "Projects", contact: "Contact" };
const visitLabels: Record<Visit["outcome"], string> = { loaded: "Loaded", partial: "Partial", timeout: "Timeout", "503": "HTTP 503" };
const queueNames = { upstream: "the upstream link", edge: "the QoS router", server: "the web server" };
function Preview({ network, visit }: { network: Network; visit: (page: Page) => void }) {
    const [html, css, body, image] = network.resources;
    const waiting = resourcePending(html, network.tick);
    const loaded = html.state === "ok";
    const content = loaded && body.state === "ok";
    const page = network.page;
    const loading = network.resources.some(resource => resourcePending(resource, network.tick));
    const status = waiting ? "Loading HTML" : loaded
        ? loading ? "Loading assets" : network.resources.every(resource => resource.state === "ok") ? "HTTP 200" : "Partial load"
        : html.state === "503" ? "HTTP 503" : "Timeout";
    const failure = html.failure;
    const timeoutReason = failure
        ? `HTML request ${failure.kind === "drop" ? "dropped at" : "expired in the queue at"} ${queueNames[failure.stage]}.`
        : `No HTML response within ${TIMEOUT * TICK_MS} ms.`;
    return <div className={styles.browser}>
        <div className={styles.browserChrome}>
            <span className={styles.address}>portfolio.lab/{page === "home" ? "" : page}</span>
            <span className={styles.http} data-tone={status === "HTTP 200" ? "ok" : status.startsWith("Loading") ? undefined : "warn"}>{status}</span>
            <button type="button" className={styles.reload} aria-label="Reload simulated site" onClick={() => visit(page)}><RefreshCw size={13} /></button>
        </div>
        <div className={styles.site} data-styled={loaded && css.state === "ok"} data-failed={!loaded && !waiting}>
            {(loaded || waiting) && <div className={styles.siteNav}>
                <strong>Daniel Alves</strong>
                <nav aria-label="Simulated site">{(Object.keys(pages) as Page[]).map(key => <button key={key} type="button" aria-current={page === key ? "page" : undefined} onClick={() => visit(key)}>{pages[key]}</button>)}</nav>
            </div>}
            <div className={styles.siteContent}>
                <div className={styles.previewImage} hidden={!content || page !== "projects" || image?.state !== "ok"}>
                    <Image src="/projects/tasker.png" alt="Tasker dashboard" fill sizes="(max-width: 440px) 90px, 112px" unoptimized loading="eager" />
                </div>
                {content ? <div>
                    <h4>{page === "home" ? "Software and security" : page === "projects" ? "Tasker" : "Contact"}</h4>
                    <p>{page === "home" ? "Projects in web development and applied security." : page === "projects" ? "An app to organize tasks and projects." : "Daniel Alves · Development and security."}</p>
                    {page === "home" && <button type="button" className={styles.siteAction} onClick={() => visit("projects")}>View projects <ArrowRight size={13} /></button>}
                    {page === "projects" && image?.state !== "ok" && <small>{image && resourcePending(image, network.tick) ? "Loading image…" : "The image failed to load."}</small>}
                </div> : <div className={styles.siteWaiting}>
                    <Clock3 size={21} />
                    <strong>{waiting ? "Waiting for the server…" : !loaded ? status === "HTTP 503" ? "Server busy" : "The site is not responding" : resourcePending(body, network.tick) ? "Loading content…" : "The content failed to load"}</strong>
                    {status === "Timeout" && <small>{timeoutReason}</small>}
                    {!waiting && !content && <button type="button" onClick={() => visit(page)}>Retry</button>}
                </div>}
            </div>
        </div>
    </div>;
}

export function Service({ network, config, sample, baseline, visit }: { network: Network; config: Config; sample: Metrics | null; baseline?: boolean; visit: (page: Page) => void }) {
    const goal = sample ? slo(sample, config) : null;
    const visits = network.recentVisits;
    const loadedVisits = visits.filter(visit => visit.outcome === "loaded").length;
    return <article className={styles.service} data-baseline={Boolean(baseline)}>
        <div className={styles.serviceHead}><h3><span>{baseline ? "A" : "B"}</span>{baseline ? "Baseline" : "Comparison"}</h3><span>{policyName[network.policy]}{network.policy === "adaptive" && ` · ${fmt(network.share * 100)}% web target`}</span></div>
        <Preview network={network} visit={visit} />
        <div className={styles.visits}>
            <span>Recent visits</span>
            {visits.length ? <>
                <strong>{loadedVisits}/{visits.length} loaded</strong>
                <ol aria-label="Recent page visits, oldest first">{visits.map(({ at, outcome }) => <li key={at}
                    data-tone={outcome === "loaded" ? "ok" : "warn"} title={`Visit at ${fmt(at / 100, 1)} s`}>{visitLabels[outcome]}</li>)}</ol>
            </> : <span>Waiting for the first visit</span>}
        </div>
        <dl className={styles.metrics}>
            {([
                ["HTTP P95", sample?.p95 ?? null, 0, "ms", goal?.latency ?? null],
                ["HTTP success", sample?.success ?? null, 1, "%", goal?.success ?? null],
                ["Web packet loss", sample?.loss ?? null, 1, "%", goal?.loss ?? null],
                ["Goodput", sample?.goodput ?? null, 1, "Mb/s", null],
            ] as const).map(([label, value, decimals, units, passes]) => <div key={label}>
                <dt>{label}</dt>
                <dd data-tone={passes === false ? "warn" : undefined} title={sloLabel(passes)}>{fmt(value, decimals)}{value !== null && <small>{units}</small>}{sloLabel(passes) && <span className={styles.srOnly}>, {sloLabel(passes)}</span>}</dd>
            </div>)}
        </dl>
    </article>;
}

type Metric = Exclude<keyof Sample, "t">;
type Series = { label: string; key: Metric; baseline?: boolean; color?: string };
const groups: Record<string, { unit: string; series: Series[]; ceiling?: number }> = {
    "HTTP P95 and mean": { unit: "ms", series: [{ label: "P95 · network A", key: "p95", baseline: true }, { label: "P95 · network B", key: "p95" }, { label: "Mean · network B", key: "mean", color: "#dcb675" }] },
    "Demand and capacity": { unit: "Mb/s", series: [{ label: "Demand", key: "offered" }, { label: "Minimum link capacity", key: "capacity", color: "#dcb675" }, { label: "Admitted at router", key: "accepted", color: "#7cbff2" }, { label: "Rejected before server", key: "rejected", color: "#eea094" }] },
    "Network queues": { unit: "packets", series: [{ label: "Network A", key: "queued", baseline: true }, { label: "Network B", key: "queued" }] },
    "Web packet loss": { unit: "%", ceiling: 100, series: [{ label: "Network A", key: "loss", baseline: true }, { label: "Network B", key: "loss" }] },
    "Throughput by class": { unit: "Mb/s", series: [{ label: "Web · network B", key: "web" }, { label: "Background · network B", key: "bg", color: "#dcb675" }, { label: "Goodput · network B", key: "goodput", color: "#7cbff2" }] },
    "Availability and success": { unit: "%", ceiling: 100, series: [{ label: "HTTP success · network A", key: "success", baseline: true }, { label: "HTTP success · network B", key: "success" }, { label: "HTML availability · network B", key: "availability", color: "#dcb675" }] },
    "SLO compliance": { unit: "%", ceiling: 100, series: [{ label: "Objectives met · network A", key: "compliance", baseline: true }, { label: "Objectives met · network B", key: "compliance" }] },
    "Bandwidth reservation": { unit: "%", ceiling: 100, series: [{ label: "Web share · network B", key: "share" }] },
    "Jitter and RTT": { unit: "ms", series: [{ label: "HTTP jitter · network A", key: "jitter", baseline: true }, { label: "HTTP jitter · network B", key: "jitter" }, { label: "Mean RTT · network B", key: "rtt", color: "#dcb675" }] },
};

export function Chart({ a, b, config, chosen, choose }: { a: Network; b: Network; config: Config; chosen: string; choose: (value: string) => void }) {
    const plot = useRef<HTMLDivElement>(null);
    const [width, setWidth] = useState(660);
    useEffect(() => {
        if (!plot.current) return;
        const observer = new ResizeObserver(([entry]) => setWidth(Math.max(240, Math.floor(entry.contentRect.width))));
        observer.observe(plot.current);
        return () => observer.disconnect();
    }, []);
    const group = groups[chosen];
    const series = group.series.map(series => ({ ...series,
        color: series.color ?? (series.baseline ? "var(--baseline)" : "var(--accent)"),
        history: series.baseline ? a.history : b.history,
    }));
    const withGoal = chosen === "HTTP P95 and mean" ? config.p95 : chosen === "Web packet loss" ? config.loss : chosen === "Availability and success" ? config.success : null;
    const maximum = group.ceiling ?? Math.max(10, ...series.flatMap(series => series.history.map(point => point[series.key] ?? 0)), withGoal ?? 0);
    const t = Math.max(a.tick, b.tick) / 100;
    const end = Math.max(t, 12), start = Math.max(0, end - 45);
    const height = width < 440 ? 178 : 204;
    const x = (time: number) => 50 + (time - start) * (width - 72) / (end - start);
    const y = (value: number) => 13 + (1 - value / maximum) * (height - 44);
    return <section className={styles.chart}>
        <div className={styles.sectionTitle}><h2>Time series</h2><select aria-label="Chart metric" value={chosen} onChange={event => choose(event.target.value)}>{Object.keys(groups).map(name => <option key={name}>{name}</option>)}</select></div>
        <div ref={plot} className={styles.plot}>
            <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label={`${chosen}, last 45 seconds`}>
                {[0, .25, .5, .75, 1].map(f => <g key={f}><line x1="50" x2={width - 22} y1={y(f * maximum)} y2={y(f * maximum)} /><text x="44" textAnchor="end" y={y(f * maximum) + 4}>{fmt(f * maximum)}</text></g>)}
                {(width < 440 ? [0, .5, 1] : [0, .25, .5, .75, 1]).map(f => <text key={f} x={x(start + (end - start) * f)} y={height - 8} textAnchor="middle">{fmt(start + (end - start) * f)} s</text>)}
                {withGoal !== null && <line className={styles.goalLine} x1={x(start)} x2={x(end)} y1={y(withGoal)} y2={y(withGoal)} />}
                {series.map(item => {
                    let contiguous = false;
                    const data = item.history.filter(p => p.t >= start);
                    const d = data.map(point => {
                        const value = point[item.key];
                        if (value === null) { contiguous = false; return ""; }
                        const step = `${contiguous ? "L" : "M"}${x(point.t)},${y(value)}`;
                        contiguous = true;
                        return step;
                    }).join(" ");
                    const value = data.at(-1)?.[item.key];
                    return <g key={item.label}><path d={d} fill="none" stroke={item.color} strokeWidth={item.baseline ? 1.5 : 2} strokeDasharray={item.baseline ? "4 4" : undefined} vectorEffect="non-scaling-stroke" />
                        {typeof value === "number" && <circle cx={x(data.at(-1)!.t)} cy={y(value)} r="3" fill={item.color} />}</g>;
                })}
            </svg>
        </div>
        <div className={styles.legend}>{series.map(item => <span key={item.label}><i className={item.baseline ? styles.dashed : undefined} style={{ color: item.color }} />{item.label} · {fmt(item.history.at(-1)?.[item.key] ?? null, 1)} {group.unit}</span>)}{withGoal !== null && <span><i className={styles.goal} /> SLO · {withGoal} {group.unit}</span>}</div>
    </section>;
}
