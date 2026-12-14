"use client";

import { ArrowLeft, ChevronLeft, ChevronRight, Maximize, Pause, Play, RotateCcw, X } from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { Experiments, Model, Settings } from "./Details";
import { Network, type Page } from "./engine";
import { experiment, type Experiment } from "./experiments";
import { defaults, POLICIES, policyName, scenarios, TIMEOUT, workload, type Config, type Policy, type Scenario } from "./model";
import { Chart, fmt, Service, Topology, type Node } from "./Monitor";
import styles from "./qos.module.css";

const stages = [
    ["normal", "fifo", "Establish the baseline", "Check P95, HTTP success and web packet loss before adding load."],
    ["ramp", "fifo", "Raise the offered load", "Watch the queue grow as demand approaches link capacity."],
    ["congestion", "fifo", "Observe service degradation", "Navigate the simulated site. Resource losses and delays change what you see."],
    ["protected", "static", "Apply static QoS", "Both networks receive the same load. Router B separates traffic classes and reserves web capacity."],
    ["protected", "adaptive", "Adjust the reservation automatically", "Wait for the web burst and check the timeline to see when and why the share changes."],
    ["protected", "adaptive", "Compare both networks", "Read success alongside P95 and background throughput. P95 covers successful responses only."],
    ["upstream", "adaptive", "Move the bottleneck upstream", "Select the upstream link. Packets dropped there never reach the QoS router."],
    ["protected", "adaptive", "Review the experiment", "Compare FIFO, fixed reservation and adaptive reservation with the same seed and load duration."],
] as const satisfies readonly (readonly [Scenario, Policy, string, string])[];
const cases = [["normal", "A", "Normal"], ["congestion", "B", "Congestion"], ["protected", "C", "Protection"], ["upstream", "D", "Upstream"]] as const;
const tabs = [["monitor", "Monitor"], ["experiment", "Experiments"], ["model", "Model"]] as const;
type View = typeof tabs[number][0];
const compare = (policy: Policy) => [new Network("fifo"), new Network(policy)] as const;
const basePolicies: Policy[] = ["fifo", "static", "adaptive"];

export default function Lab() {
    const [config, setConfig] = useState(defaults);
    const [networks, setNetworks] = useState(() => compare("fifo"));
    const [policy, setPolicy] = useState<Policy>("fifo");
    const [running, setRunning] = useState(true);
    const [speed, setSpeed] = useState(1);
    const [tick, setTick] = useState(0);
    const [firstLiveSecond, setFirstLiveSecond] = useState(1);
    const [view, setView] = useState<View>("monitor");
    const [graph, setGraph] = useState("HTTP P95 and mean");
    const [node, setNode] = useState<Node>("edge");
    const [demo, setDemo] = useState<number | null>(null);
    const [replay, setReplay] = useState(false);
    const [draft, setDraft] = useState<Config>({ ...defaults, scenario: "protected" });
    const [policies, setPolicies] = useState<Policy[]>(basePolicies);
    const [report, setReport] = useState<Experiment | null>(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const [a, b] = networks;
    const showLiveSample = (b.history.at(-1)?.t ?? 0) >= firstLiveSecond;

    const reset = useCallback((selected: Policy, incident?: string) => {
        const next = compare(selected);
        if (incident) next[1].log(incident);
        setNetworks(next); setPolicy(selected); setTick(0); setFirstLiveSecond(1); setReplay(false);
    }, []);

    useEffect(() => {
        if (!running || view !== "monitor") return;
        const timer = window.setInterval(() => {
            for (let index = 0; index < 10 * speed; index++) {
                const active = !replay || b.tick < config.duration * 100;
                if (!active && b.tick === config.duration * 100) networks.forEach(network => network.endLoad());
                if (!active && b.tick > config.duration * 100 + TIMEOUT) { setRunning(false); setReplay(false); break; }
                const arrivals = active ? workload(b.tick, config) : [];
                networks.forEach(network => network.step(arrivals, config));
            }
            setTick(b.tick);
        }, 100);
        return () => window.clearInterval(timer);
    }, [b, config, networks, replay, running, speed, view]);

    const run = useCallback(async (parameters: Config, selected: Policy[]) => {
        setBusy(true); setError("");
        try {
            setReport(await experiment(parameters, selected, () => new Promise(resolve => requestAnimationFrame(() => resolve()))));
        } catch { setError("The experiment could not be completed."); }
        finally { setBusy(false); }
    }, []);

    const beginStage = useCallback((stage: number) => {
        const [scenario, selected] = stages[stage];
        const parameters = { ...defaults, scenario };
        reset(selected); setConfig(parameters); setRunning(true); setSpeed(1); setDemo(stage);
        setNode(scenario === "upstream" ? "upstream" : "edge");
        setGraph(stage === 1 ? "Demand and capacity" : stage === 5 || stage === 6 ? "Web packet loss" : "HTTP P95 and mean");
        setView(stage === stages.length - 1 ? "experiment" : "monitor");
        if (stage === stages.length - 1) {
            setDraft(parameters); setPolicies(basePolicies);
            void run(parameters, basePolicies);
        }
    }, [reset, run]);

    useEffect(() => {
        if (demo === null) return;
        document.getElementById("presentation-step")?.focus({ preventScroll: true });
        const keydown = (event: KeyboardEvent) => {
            const tag = event.target instanceof HTMLElement ? event.target.tagName : "";
            if (["INPUT", "SELECT", "TEXTAREA"].includes(tag) && event.key !== "Escape") return;
            if (event.key === "Escape") setDemo(null);
            if (busy) return;
            if (event.key === "ArrowLeft" && demo > 0) { event.preventDefault(); beginStage(demo - 1); }
            if (event.key === "ArrowRight" && demo < stages.length - 1) { event.preventDefault(); beginStage(demo + 1); }
            if (event.code === "Space" && !["BUTTON", "SUMMARY", "A"].includes(tag)) {
                event.preventDefault(); setRunning(value => !value);
            }
        };
        window.addEventListener("keydown", keydown);
        return () => window.removeEventListener("keydown", keydown);
    }, [beginStage, busy, demo]);

    function setScenario(scenario: Scenario) {
        const selected = scenario === "normal" || scenario === "congestion" ? "fifo" : "adaptive";
        if (scenario === config.scenario) {
            if (selected !== policy) choosePolicy(selected);
            return;
        }
        setConfig({ ...config, scenario });
        setReplay(false);
        const incident = `${scenarios[scenario]} · ${policyName[selected]}.`;
        if (replay || [scenario, config.scenario].some(value => value === "upstream" || value === "connections")) reset(selected, incident);
        else {
            b.setPolicy(selected); b.log(incident); setPolicy(selected);
            setFirstLiveSecond(Math.ceil(b.tick / 100) + 1);
            networks.forEach(network => network.restartPreview());
        }
        setNode(scenario === "upstream" ? "upstream" : "edge");
    }

    function choosePolicy(selected: Policy) {
        b.setPolicy(selected);
        b.log(`Router now uses ${policyName[selected]}. Queued requests stay in the model.`);
        setPolicy(selected);
        setFirstLiveSecond(Math.ceil(b.tick / 100) + 1);
        networks.forEach(network => network.restartPreview());
    }

    function compareLocalPolicies() {
        const parameters = { ...defaults, scenario: "protected" as const };
        const selected: Policy[] = ["fifo", "adaptive"];
        setDraft(parameters); setPolicies(selected); setReport(null); setView("experiment");
        void run(parameters, selected);
    }

    function visit(page: Page) {
        networks.forEach(network => network.visit(page));
        setTick(value => value <= 0 ? value - 1 : -1); // Refresh even when paused, without advancing simulated time.
    }

    function replayResult(parameters: Config, selected: Policy) {
        reset(selected); setConfig(parameters); setDemo(null); setView("monitor"); setSpeed(1); setReplay(true); setRunning(true);
    }

    return <main className={styles.lab} id="main-content" data-presentation={demo !== null}>
        <header className={styles.header}><div className={`${styles.container} ${styles.navbar}`}>
            <Link href="https://danielalves.xyz/#case-files" prefetch={false} className={styles.back}><ArrowLeft size={15} /> Portfolio</Link>
            {demo === null && <nav className={styles.tabs} aria-label="Lab views">{tabs.map(([id, label]) =>
                <button type="button" key={id} aria-current={view === id ? "page" : undefined} onClick={() => {
                    if (id === "experiment" && !report && !busy) setDraft({ ...config, scenario: config.scenario === "normal" ? "protected" : config.scenario });
                    setView(id);
                }}>{label}</button>)}</nav>}
            <button type="button" className={styles.present} onClick={() => demo === null ? beginStage(0) : setDemo(null)} disabled={busy}>
                {demo === null ? <Maximize size={15} /> : <X size={15} />}{demo === null ? "Present" : "Exit presentation"}
            </button>
        </div></header>
        <div className={styles.container}>
            <div className={styles.headline}>
                <div><h1>QoS Under Fire</h1><p>Congestion and web availability simulator</p></div>
                {view === "monitor" && <div className={styles.run} aria-label="Simulation playback">
                    <span className={styles.clock} data-running={running}><i />{running ? replay ? "Replay" : "Running" : "Paused"} <strong>{fmt((tick < 0 ? b.tick : tick) / 100, 1)} s</strong></span>
                    <div className={styles.actions}>
                        <button type="button" className={styles.primary} onClick={() => setRunning(!running)}>{running ? <Pause size={15} /> : <Play size={15} />}{running ? "Pause" : "Start"}</button>
                        <button type="button" aria-label="Reset" title="Reset simulation" onClick={() => reset(policy)}><RotateCcw size={15} /></button>
                        <select aria-label="Speed" value={speed} onChange={event => setSpeed(Number(event.target.value))}>{[1, 2, 4].map(rate => <option key={rate} value={rate}>{rate}×</option>)}</select>
                    </div>
                </div>}
            </div>
            {demo !== null && <div className={styles.demo}>
                <div><h2 id="presentation-step" tabIndex={-1}>{stages[demo][2]}</h2><p>{stages[demo][3]}</p></div>
                <div className={styles.actions}><span>Step {demo + 1} of {stages.length}</span>
                    <button type="button" disabled={demo <= 0 || busy} onClick={() => beginStage(demo - 1)} aria-label="Previous step"><ChevronLeft size={18} /></button>
                    <button type="button" disabled={demo >= stages.length - 1 || busy} onClick={() => beginStage(demo + 1)} aria-label="Next step"><ChevronRight size={18} /></button></div>
            </div>}
            {view === "monitor" && <>
                {demo === null && <section className={styles.control} aria-label="Scenario controls">
                    <div className={styles.controlLine}>
                        <div className={styles.scenarioControls}><div className={styles.scenarios} aria-label="Main scenarios">{cases.map(([id, letter, name]) =>
                            <button type="button" key={id} aria-pressed={config.scenario === id} onClick={() => setScenario(id)}><span>{letter}</span>{name}</button>)}</div>
                            <select aria-label="Other scenarios" value={cases.some(([id]) => id === config.scenario) ? "" : config.scenario} onChange={event => {
                                if (event.target.value) setScenario(event.target.value as Scenario);
                            }}><option value="" disabled>More scenarios</option>{Object.entries(scenarios).slice(4).map(([id, name]) => <option key={id} value={id}>{name}</option>)}</select>
                        </div>
                        <label className={styles.label}>Network B policy <select value={policy} onChange={event => choosePolicy(event.target.value as Policy)}>{POLICIES.map(id => <option key={id} value={id}>{policyName[id]}</option>)}</select></label>
                    </div>
                    <details className={styles.settings}><summary>Infrastructure, load and SLOs</summary><Settings config={config} change={value => {
                        if (value.seed !== config.seed) reset(policy);
                        else setFirstLiveSecond(Math.ceil(b.tick / 100) + 1);
                        setConfig(value);
                    }} /></details>
                </section>}
                <section className={styles.comparison} aria-label="Service comparison">
                    <div className={styles.sectionTitle}><h2>Service comparison</h2>
                        {demo === null && <button type="button" onClick={compareLocalPolicies} disabled={busy}>Run FIFO vs. Adaptive QoS</button>}
                    </div>
                    <p className={styles.comparisonNote}>{config.scenario === "upstream"
                        ? `Upstream drops affect both paths before B applies ${policyName[policy]}. Select C to move congestion to the router.`
                        : policy === "fifo" ? "Both routers use FIFO. The same arrivals produce matching results."
                        : config.scenario === "protected" ? `B applies ${policyName[policy]} at the congested router. Compare HTTP success and web packet loss with A.`
                        : "Both previews retry the same page. Recent visits show which path loaded it more often."}</p>
                    <div className={styles.services}>
                        <Service network={a} config={config} sample={showLiveSample ? a.last : null} baseline visit={visit} />
                        <Service network={b} config={config} sample={showLiveSample ? b.last : null} visit={visit} />
                    </div>
                    <p className={styles.comparisonNote}>{showLiveSample ? "Live metrics · Last full second" : running
                        ? "Collecting a full second with these settings…" : "Paused. Start to measure these settings."}</p>
                </section>
                <Topology network={b} config={config} selected={node} select={setNode} running={running} />
                <div className={styles.telemetry}>
                    <Chart a={a} b={b} config={config} chosen={graph} choose={setGraph} />
                    <section className={styles.events}><div className={styles.sectionTitle}><h2>Timeline</h2><span>Network B</span></div>
                        {b.incidents.length ? <ol>{b.incidents.map(({ tick, text }, index) => <li key={`${tick}-${index}`}><time>{fmt(tick / 100, 1)} s</time><span>{text}</span></li>)}</ol> : <p>No network events yet.</p>}
                    </section>
                </div>
            </>}
            {view === "experiment" && <Experiments config={draft} change={setDraft} policies={policies} select={setPolicies} report={report} busy={busy} error={error} setError={setError} run={() => void run(draft, policies)} replay={replayResult} />}
            {view === "model" && <Model network={b} config={config} />}
            <footer className={styles.footer}>Local simulation · 10 ms per step</footer>
        </div>
    </main>;
}
