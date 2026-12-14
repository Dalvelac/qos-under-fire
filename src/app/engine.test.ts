import { deepStrictEqual, equal, ok } from "node:assert/strict";
import { test } from "node:test";
import { Network } from "./engine";
import { csv, experiment, parseExperiment } from "./experiments";
import { BUFFER, defaults, edgeRate, POLICIES, serverBuffer, serverRate, slo, TIMEOUT, tokenBucket, upstreamRate, workload } from "./model";

test("same workload conserves both classes and respects every queue and service budget", () => {
    const config = { ...defaults, scenario: "burst" as const, edge: 5, upstream: 8, background: 100, web: 20, server: 2 };
    for (const policy of POLICIES) {
        const network = new Network(policy, true);
        for (let t = 0; t < 480; t++) {
            const before = network.result();
            network.step(t < 400 ? workload(t, config) : [], config);
            const m = network.result();
            ok(m.upstreamOut - before.upstreamOut <= upstreamRate(config));
            ok(m.edgeOut - before.edgeOut <= edgeRate(config));
            ok(m.serverOut - before.serverOut <= serverRate(config));
            ok(network.queues.upstream.length <= BUFFER && network.queues.edge.length <= BUFFER);
            ok(network.queues.server.length <= serverBuffer(config));
            const pending = [...Object.values(network.queues).flat(), ...network.returning.map(item => item.packet)];
            equal(m.count, m.resolved + pending.filter(packet => packet.web).length);
            equal(m.backgroundOffered, m.backgroundSent + m.backgroundTimedOut + m.backgroundUpstreamLost + m.backgroundEdgeLost + m.policed + pending.filter(packet => !packet.web).length);
        }
        const m = network.result();
        equal(m.count, m.resolved);
        ok(m.lost > 0);
        ok(m.timedOut > 0);
        ok(Object.values(m).every(value => value === null || Number.isFinite(value) && value >= 0));
    }
});

test("empty path accounts for three distinct services and nominal return before success", () => {
    const n = new Network("fifo", true);
    n.step([true], defaults);
    for (let t = 1; t < 5; t++) { n.step([], defaults); equal(n.result().ok, 0); }
    n.step([], defaults);
    equal(n.result().ok, 1);
    equal(n.result().p95, 50);
    equal(n.result().rtt, 40);
    equal(n.resources[0].state, "ok");
    const withoutTraffic = new Network("fifo", true);
    for (let t = 0; t <= TIMEOUT; t++) withoutTraffic.step([], defaults);
    equal(withoutTraffic.result().success, null);
    equal(withoutTraffic.resources[0].state, "timeout");
});

test("policing refills at a bounded rate and strict priority and reserves split the real budget", () => {
    deepStrictEqual(tokenBucket(100, 4, 12, 9), { tokens: 3, admitted: 9 });
    deepStrictEqual(tokenBucket(3, 4, 12, 9), { tokens: 0, admitted: 7 });
    for (const [policy, webCount] of [["static", 7], ["roundRobin", 10], ["priority", 20]] as const) {
        const n = new Network(policy, true);
        n.queues.edge = Array.from({ length: 60 }, (_, i) => ({ web: i >= 30, born: 0 }));
        n.step([], { ...defaults, edge: 20 });
        equal(n.result().edgeOut, 20);
        equal(n.queues.server.length, webCount);
        equal(n.result().backgroundSent, 20 - webCount);
    }
});

test("controller stays within reservations, recovers and leaves upstream losses intact", async () => {
    const n = new Network("adaptive", true);
    const congested = { ...defaults, scenario: "protected" as const };
    for (let t = 0; t < 1300; t++) { n.step(workload(t, congested), congested); ok(n.share >= .35 && n.share <= .8); }
    ok(n.share > .35);
    const quiet = { ...defaults, background: 0, web: 1 };
    for (let t = 0; t < 2300; t++) n.step(workload(t, quiet), quiet);
    equal(n.share, .35);
    equal(n.last.success, 100);
    const { results } = await experiment({ ...defaults, scenario: "upstream" }, [...POLICIES]);
    ok(results[0].metrics.upstreamLost > 0);
    ok(results.every(row => row.metrics.upstreamLost === results[0].metrics.upstreamLost));
});

test("worked experiment is deterministic, exports round-trip and reports 503 separately", async () => {
    const config = { ...defaults, scenario: "protected" as const };
    const policies = ["fifo", "static", "adaptive"] as const;
    const first = await experiment(config, [...policies]);
    deepStrictEqual(first, await experiment(config, [...policies]));
    deepStrictEqual(parseExperiment(JSON.parse(JSON.stringify(first))), { config, policies: [...policies] });
    equal(csv(first).trim().split("\n").length, 4);
    const [fifo, fixed, adaptive] = first.results.map(row => row.metrics);
    equal(fifo.count, adaptive.count);
    ok(adaptive.ok > fixed.ok && fixed.ok > fifo.ok);
    ok(adaptive.backgroundSent < fixed.backgroundSent && fixed.backgroundSent < fifo.backgroundSent);
    const server = await experiment({ ...defaults, scenario: "connections", duration: 5 }, ["fifo"]);
    ok(server.results[0].metrics.unavailable > 0);
    equal(server.results[0].metrics.lost, 0);
    deepStrictEqual(slo({ p95: 200, success: 99, loss: 1 }, defaults), { latency: false, success: true, loss: false });
});

test("paired previews retain different visit outcomes for local QoS and agree on upstream drops", () => {
    for (const scenario of ["protected", "upstream"] as const) {
        const config = { ...defaults, scenario };
        const fifo = new Network("fifo", true);
        const adaptive = new Network("adaptive", true);
        fifo.visit("projects");
        adaptive.visit("projects");
        for (let t = 0; t < 770; t++) {
            const arrivals = workload(t, config);
            fifo.step(arrivals, config);
            adaptive.step(arrivals, config);
        }
        equal(fifo.recentVisits.at(-1)?.outcome, "timeout");
        equal(fifo.resources[0].failure?.stage, scenario === "upstream" ? "upstream" : "edge");
        equal(adaptive.recentVisits.at(-1)?.outcome, scenario === "upstream" ? "timeout" : "loaded");
        deepStrictEqual(fifo.recentVisits.map(visit => visit.at), adaptive.recentVisits.map(visit => visit.at));
        if (scenario === "upstream") deepStrictEqual(fifo.recentVisits, adaptive.recentVisits);
        adaptive.restartPreview();
        equal(adaptive.recentVisits.length, 0);
        equal(adaptive.resources[0].state, "waiting");
        equal(adaptive.page, "projects");
    }
});
