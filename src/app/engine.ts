import { BUFFER, edgeRate, mean, PACKET_MBPS, p95, percent, RETURN, serverBuffer, serverRate, slo, TICK_MS, TIMEOUT, tokenBucket, upstreamRate, type Config, type Policy } from "./model";

type Packet = { web: boolean; born: number; resource?: number; rtt?: number };
type Outcome = "ok" | "loss" | "timeout" | "503";
export type Page = "home" | "projects" | "contact";
type Queue = "upstream" | "edge" | "server";
export type Resource = {
    state: "waiting" | "sent" | Outcome;
    until?: number;
    latency?: number;
    failure?: { stage: Queue; kind: "drop" | "deadline" };
};
export const resourcePending = ({ state, until }: Resource, tick: number) =>
    state === "waiting" || state === "sent" || (state === "loss" && tick < (until ?? 0));
export type Visit = { at: number; outcome: "loaded" | "partial" | "timeout" | "503" };

type Totals = ReturnType<typeof newTotals>;
const newTotals = () => ({ offered: 0, web: 0, bg: 0, ok: 0, loss: 0, timeout: 0, unavailable: 0,
    preLoss: 0, bgPreLoss: 0, edgeLoss: 0, bgEdgeLoss: 0, police: 0, bgTimeout: 0,
    upstreamOut: 0, edgeOut: 0, webOut: 0, bgOut: 0, admitted: 0, serverOut: 0,
    delay: [] as number[], rtt: [] as number[], jitter: [] as number[], ticks: 0 });

export function metrics(totals: Totals) {
    const resolved = totals.ok + totals.loss + totals.timeout + totals.unavailable;
    const seconds = totals.ticks * TICK_MS / 1000;
    const rate = (packets: number) => seconds ? packets * PACKET_MBPS / totals.ticks : 0;
    return {
        success: percent(totals.ok, resolved), loss: percent(totals.loss, resolved), mean: mean(totals.delay), p95: p95(totals.delay),
        jitter: mean(totals.jitter), rtt: mean(totals.rtt), offered: rate(totals.offered), upstream: rate(totals.upstreamOut),
        edge: rate(totals.edgeOut), web: rate(totals.webOut), bg: rate(totals.bgOut), goodput: rate(totals.ok),
        accepted: rate(totals.admitted), rejected: rate(totals.police + totals.edgeLoss + totals.bgEdgeLoss + totals.preLoss + totals.bgPreLoss),
        served: seconds ? totals.serverOut / seconds : 0,
        count: totals.web, resolved, ok: totals.ok, lost: totals.loss, timedOut: totals.timeout, unavailable: totals.unavailable,
        upstreamLost: totals.preLoss, edgeLost: totals.edgeLoss, backgroundSent: totals.bgOut,
        backgroundOffered: totals.bg, backgroundUpstreamLost: totals.bgPreLoss, backgroundEdgeLost: totals.bgEdgeLoss,
        backgroundTimedOut: totals.bgTimeout, policed: totals.police, arrived: totals.offered,
        upstreamOut: totals.upstreamOut, edgeOut: totals.edgeOut, serverOut: totals.serverOut, admitted: totals.admitted,
    };
}
export type Metrics = ReturnType<typeof metrics>;
export type Sample = Metrics & { t: number; queued: number; capacity: number; share: number | null; availability: number | null; compliance: number | null };
export type Incident = { tick: number; text: string };
const stages: Queue[] = ["upstream", "edge", "server"];

export class Network {
    tick = 0;
    share = .35;
    history: Sample[] = [];
    incidents: Incident[] = [];
    queues: Record<Queue, Packet[]> = { upstream: [], edge: [], server: [] };
    returning: { packet: Packet; due: number; outcome: "ok" | "503" }[] = [];
    tokens = 0;
    window = newTotals();
    last = metrics(this.window);
    total = newTotals();
    lastDelay: number | null = null;
    lastChange = 0;
    stress = 0;
    calm = 0;
    peak = 0;
    online = 0;
    observed = 0;
    windowOnline = 0;
    windowObserved = 0;
    private dropping = [false, false, false];
    page: Page = "home";
    resources: Resource[] = [];
    recentVisits: Visit[] = [];
    visitAt = -TIMEOUT;
    private visitId = 0;
    private visitRecorded = false;
    private stopped = false;
    private probeOnline = false;

    constructor(public policy: Policy, private readonly aggregate = false) { this.visit("home"); }

    log(text: string) {
        this.incidents = [{ tick: this.tick, text }, ...this.incidents].slice(0, 18);
    }

    setPolicy(policy: Policy) {
        if (policy === this.policy) return;
        this.policy = policy;
        this.share = .35;
        this.tokens = this.stress = this.calm = this.peak = 0;
        this.lastChange = this.tick;
    }

    visit(page: Page) {
        this.page = page;
        this.visitAt = this.tick;
        this.visitId += 4;
        this.visitRecorded = false;
        this.resources = Array.from({ length: page === "projects" ? 4 : 3 }, () => ({ state: "waiting" }));
    }

    restartPreview() {
        this.recentVisits = [];
        this.visit(this.page);
    }

    private recordVisit(refresh: boolean) {
        if (this.visitRecorded) return;
        const [html] = this.resources;
        let outcome: Visit["outcome"];
        if (html.state === "timeout" || html.state === "503") outcome = html.state;
        else if (html.state === "ok" && (refresh || this.resources.every(resource => !resourcePending(resource, this.tick)))) {
            outcome = this.resources.every(resource => resource.state === "ok") ? "loaded" : "partial";
        } else return;
        this.recentVisits = [...this.recentVisits.slice(-7), { at: this.visitAt, outcome }];
        this.visitRecorded = true;
    }

    private count(key: Exclude<keyof Totals, "delay" | "rtt" | "jitter">, n = 1) {
        this.window[key] += n;
        if (this.aggregate) this.total[key] += n;
    }

    private finish(packet: Packet, outcome: Outcome, stage?: Queue) {
        if (!packet.web) {
            if (outcome === "timeout") this.count("bgTimeout");
            return;
        }
        const delay = (this.tick - packet.born) * TICK_MS;
        this.count(outcome === "503" ? "unavailable" : outcome);
        if (outcome === "ok") {
            const jitter = this.lastDelay === null ? null : Math.abs(delay - this.lastDelay);
            for (const totals of this.aggregate ? [this.window, this.total] : [this.window]) {
                totals.delay.push(delay);
                totals.rtt.push(packet.rtt!);
                if (jitter !== null) totals.jitter.push(jitter);
            }
            this.lastDelay = delay;
        }
        if (packet.resource === undefined) return;
        const target = this.resources[packet.resource - this.visitId];
        if (target) {
            if (packet.resource === this.visitId && outcome !== "loss") this.probeOnline = outcome === "ok";
            target.state = outcome;
            target.latency = delay;
            if (stage) target.failure = { stage, kind: outcome === "loss" ? "drop" : "deadline" };
            target.until = outcome === "loss" ? packet.born + TIMEOUT : this.tick;
        }
    }

    private expire(stage: Queue) {
        return this.queues[stage].filter(packet => {
            if (this.tick - packet.born <= TIMEOUT) return true;
            this.finish(packet, "timeout", stage);
            return false;
        });
    }

    private admit(stage: Queue, packets: Packet[], config: Config) {
        const queue = this.queues[stage];
        const protectedEdge = stage === "edge" && this.policy !== "fifo";
        const cap = stage === "server" ? serverBuffer(config) : BUFFER;
        let web = protectedEdge ? queue.filter(packet => packet.web).length : 0;
        const policeRate = Math.floor(edgeRate(config) * .9);
        const token = protectedEdge ? tokenBucket(this.tokens, policeRate, 3 * policeRate, packets.filter(packet => !packet.web).length) : null;
        if (token) this.tokens = token.tokens;
        let allowed = token?.admitted ?? packets.length;
        for (const packet of packets) {
            if (!packet.web && allowed-- <= 0) { this.count("police"); continue; }
            const classFull = protectedEdge && (packet.web ? web >= 120 : queue.length - web >= 100);
            if (queue.length < cap && !classFull) {
                queue.push(packet);
                web += Number(packet.web);
                if (stage === "edge") this.count("admitted");
            } else if (stage === "server") {
                this.returning.push({ packet, due: this.tick + RETURN, outcome: "503" });
            } else {
                this.count(stage === "upstream" ? (packet.web ? "preLoss" : "bgPreLoss") : (packet.web ? "edgeLoss" : "bgEdgeLoss"));
                this.finish(packet, "loss", stage);
            }
        }
    }

    private schedule(cap: number) {
        const queue = this.queues.edge;
        if (this.policy === "fifo") return queue.splice(0, cap);
        const share = this.policy === "roundRobin" ? .5 : this.share;
        const reserved = this.policy === "priority" ? cap : Math.max(1, Math.floor(cap * (share + 1e-9)));
        const limit = Math.floor(cap * .9); // per-tick shaping of the secondary class
        const web = queue.filter(packet => packet.web);
        const bg = queue.filter(packet => !packet.web);
        const webCount = Math.min(web.length, reserved);
        const bgCount = Math.min(bg.length, cap - webCount, limit);
        const extraWeb = Math.min(web.length - webCount, cap - webCount - bgCount);
        const extraBg = Math.min(bg.length - bgCount, cap - webCount - bgCount - extraWeb, limit - bgCount);
        const chosen = new Set([...web.slice(0, webCount + extraWeb), ...bg.slice(0, bgCount + extraBg)]);
        this.queues.edge = queue.filter(packet => !chosen.has(packet));
        return queue.filter(packet => chosen.has(packet));
    }

    private nextResource() {
        if (this.tick - this.visitAt > 4 * TIMEOUT) return -1;
        if (this.resources[0].state === "waiting") return 0;
        return this.resources[0].state === "ok" ? this.resources.findIndex(resource => resource.state === "waiting") : -1;
    }

    step(arrivals: boolean[], config: Config) {
        this.tick++;
        this.count("ticks");
        for (const stage of stages) this.queues[stage] = this.expire(stage);
        this.returning = this.returning.filter(({ packet, due, outcome }) => {
            if (due > this.tick) return true;
            this.finish(packet, this.tick - packet.born > TIMEOUT ? "timeout" : outcome);
            return false;
        });
        const webOut = this.queues.server.splice(0, serverRate(config));
        const edgeOut = this.schedule(edgeRate(config));
        const upstreamOut = this.queues.upstream.splice(0, upstreamRate(config));
        this.count("upstreamOut", upstreamOut.length);
        this.count("edgeOut", edgeOut.length);
        this.count("serverOut", webOut.length);
        const toServer = edgeOut.filter(packet => packet.web);
        this.count("webOut", toServer.length);
        this.count("bgOut", edgeOut.length - toServer.length);
        for (const packet of toServer) packet.rtt = (this.tick - packet.born + RETURN) * TICK_MS;
        for (const packet of webOut) this.returning.push({ packet, due: this.tick + RETURN, outcome: "ok" });
        this.admit("server", toServer, config);
        this.admit("edge", upstreamOut, config);
        if (arrivals.length) {
            const packets = arrivals.map(web => {
                const index = web ? this.nextResource() : -1;
                if (index >= 0) this.resources[index].state = "sent";
                this.count(web ? "web" : "bg");
                return { web, born: this.tick, resource: index >= 0 ? this.visitId + index : undefined };
            });
            this.count("offered", packets.length);
            this.admit("upstream", packets, config);
        }
        this.peak = Math.max(this.peak, this.queues.edge.filter(packet => packet.web).length);
        const html = this.resources[0];
        if ((html.state === "loss" && !resourcePending(html, this.tick))
            || (html.state === "waiting" && this.tick - this.visitAt > TIMEOUT)) {
            html.state = "timeout";
            this.probeOnline = false;
        }
        const refresh = this.tick - this.visitAt >= 200 && arrivals.length > 0;
        this.recordVisit(refresh);
        if (refresh) this.visit(this.page);
        if (this.tick >= TIMEOUT && !this.stopped) {
            this.observed++;
            this.windowObserved++;
            if (this.probeOnline) { this.online++; this.windowOnline++; }
        }
        if (this.tick % 100 === 0) this.sample(config);
    }

    endLoad() { this.stopped = true; }

    private sample(config: Config) {
        const latest = metrics(this.window);
        this.last = latest;
        const goals = Object.values(slo(latest, config)).filter(value => value !== null);
        this.history = [...this.history.slice(-89), {
            ...latest, t: this.tick / 100, capacity: Math.min(upstreamRate(config), edgeRate(config)) * PACKET_MBPS,
            queued: this.queues.upstream.length + this.queues.edge.length,
            share: this.reservation(config), availability: percent(this.windowOnline, this.windowObserved),
            compliance: percent(goals.filter(Boolean).length, goals.length),
        }];
        const incidents = [
            [latest.upstreamLost + latest.backgroundUpstreamLost, "The upstream queue is dropping traffic. The local policy only sees packets that reach the router.", "The upstream link has stopped dropping traffic."],
            [latest.edgeLost + latest.backgroundEdgeLost, "The router queue is full. Excess arrivals are being dropped.", "Router queue drops have stopped."],
            [latest.unavailable, "The server is rejecting requests with HTTP 503.", "The server has stopped returning HTTP 503."],
        ] as const;
        incidents.forEach(([count, onset, recovery], i) => {
            const dropping = count > 0;
            if (dropping !== this.dropping[i]) this.log(dropping ? onset : recovery);
            this.dropping[i] = dropping;
        });
        const packetsPerTick = Math.max(1, Math.floor(edgeRate(config) * (this.share + 1e-9)));
        const slow = latest.p95 !== null && latest.p95 >= config.p95;
        const stressed = latest.edgeLost > 0 || this.peak >= packetsPerTick * (slow ? 2 : 4);
        this.stress = stressed ? this.stress + 1 : 0;
        this.calm = !stressed && this.peak < edgeRate(config) * .5 ? this.calm + 1 : 0;
        if (this.policy === "adaptive" && this.tick - this.lastChange >= 200) {
            const before = this.share;
            const reason = latest.edgeLost ? `${latest.edgeLost} local web drops`
                : slow ? `P95 of ${latest.p95} ms with a large web backlog` : `web backlog peaked at ${this.peak} packets`;
            if (this.stress >= 2) this.share = Math.min(.8, this.share + .15);
            if (this.calm >= 4) this.share = Math.max(.35, this.share - .15);
            if (Math.abs(before - this.share) > .001) {
                this.log(`${this.share > before ? reason[0].toUpperCase() + reason.slice(1) : "Low web backlog for 4 s"}. Web share target ${(before * 100).toFixed(0)}% → ${(this.share * 100).toFixed(0)}%.`);
                this.lastChange = this.tick;
                this.stress = this.calm = 0;
            }
        }
        this.peak = this.windowOnline = this.windowObserved = 0;
        this.window = newTotals();
    }

    reservation(config: Config) {
        if (this.policy === "fifo") return null;
        if (this.policy === "priority") return 100;
        const ratio = this.policy === "roundRobin" ? .5 : this.share;
        return 100 * Math.max(1, Math.floor(edgeRate(config) * (ratio + 1e-9))) / edgeRate(config);
    }

    result() {
        return { ...metrics(this.total), availability: percent(this.online, this.observed), seconds: this.tick / 100 };
    }
}
