import { Activity, MessagesSquare, SlidersHorizontal, Monitor, Moon, Settings, Sun } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import * as React from "react";

import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Composer } from "@/features/chat/Composer";
import { EmergencyControls, FlightControls, QuickSafetyBar } from "@/features/controls/FlightControls";
import { MissionLog } from "@/features/log/MissionLog";
import { FlightData } from "@/features/map/FlightData";
import { PreflightList, VerdictBadge, preflightChecks, preflightVerdict } from "@/features/safety/PreflightPanel";
import { SafetyAlerts } from "@/features/safety/SafetyAlerts";
import { SafetyBanners } from "@/features/safety/SafetyBanners";
import { Panel } from "@/features/shell/Panel";
import { TopBar } from "@/features/shell/TopBar";
import { SystemPanels } from "@/features/telemetry/SystemPanels";
import { TracePanel } from "@/features/traces/TracePanel";
import { VideoStage } from "@/features/video/VideoStage";
import { fetchTraces, fetchVideoStatus, getDashboardToken, sendJson, sendOperator } from "@/lib/api";
import { PushToTalkAudio } from "@/lib/audio";
import {
  createDashboardModel,
  describeOperatorAction,
  dismissAlert,
  isLinkLost,
  isOperatorHold,
  mergeFetchedTraces,
  pushAlert,
  reduceDashboardMessage,
  type DashboardMessage
} from "@/lib/dashboard-state";
import { buildWebSocketUrl, getPositionParts, getStateMetric } from "@/lib/format";
import { useOperatorHotkeys } from "@/lib/hotkeys";
import { appendTrail, type TrailPoint } from "@/lib/trail";
import { createFrameRequestLoop, type FrameRequestLoop } from "@/lib/video-stream";
import type { ConnectionState, DashboardSnapshot, OperatorAction, OperatorArgs, VideoStatus } from "@/types";

type Theme = "system" | "light" | "dark";

type Settings = {
  theme: Theme;
  camera: boolean;
  voice: boolean;
  showLatency: boolean;
  showFps: boolean;
};

const DEFAULT_SETTINGS: Settings = { theme: "light", camera: true, voice: true, showLatency: true, showFps: true };
const SETTINGS_KEY = "telloai.settings";
/** Give up on the "AI working" indicator if no reply ever arrives. */
const AWAIT_REPLY_TIMEOUT_MS = 45_000;

function loadSettings(): Settings {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (raw) {
      return { ...DEFAULT_SETTINGS, ...(JSON.parse(raw) as Partial<Settings>) };
    }
  } catch {
    // ignore storage failures
  }
  return DEFAULT_SETTINGS;
}

export function App() {
  const [model, setModel] = React.useState(createDashboardModel);
  const [connection, setConnection] = React.useState<ConnectionState>("connecting");
  const [videoStatus, setVideoStatus] = React.useState<VideoStatus>({ active: false });
  const [micActive, setMicActive] = React.useState(false);
  const [settings, setSettings] = React.useState<Settings>(loadSettings);
  const [fps, setFps] = React.useState(0);
  const [latencies, setLatencies] = React.useState({ voice_latency_ms: [] as number[], first_tool_ms: [] as number[] });
  const [latencyMs, setLatencyMs] = React.useState<number | null>(null);
  const [awaitingSince, setAwaitingSince] = React.useState<number | null>(null);
  const [trail, setTrail] = React.useState<TrailPoint[]>([{ x: 0, y: 0 }]);
  const [activeTab, setActiveTab] = React.useState("log");
  const [draft, setDraft] = React.useState("");
  const composerInputRef = React.useRef<HTMLInputElement | null>(null);
  const socketRef = React.useRef<WebSocket | null>(null);
  const micTurn = React.useRef<{ audio: PushToTalkAudio; socket: WebSocket; started: boolean; ending: boolean } | null>(null);
  const frameLoopRef = React.useRef<FrameRequestLoop | null>(null);
  const frameCountRef = React.useRef(0);

  const setSetting = React.useCallback(<K extends keyof Settings>(key: K, value: Settings[K]) => {
    setSettings((current) => ({ ...current, [key]: value }));
  }, []);

  React.useEffect(() => {
    try {
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
    } catch {
      // ignore storage failures
    }
  }, [settings]);

  useTheme(settings.theme);

  const appendSystemMessage = React.useCallback((text: string) => {
    setModel((current) => reduceDashboardMessage(current, { type: "chat", role: "system", text }));
  }, []);

  const discardMic = React.useCallback(() => {
    const turn = micTurn.current;
    micTurn.current = null;
    setMicActive(false);
    void turn?.audio.stop();
  }, []);

  const stopMic = React.useCallback(async () => {
    const turn = micTurn.current;
    if (!turn || turn.ending) return;
    if (!turn.started) {
      discardMic();
      return;
    }
    turn.ending = true;
    await turn.audio.stop(); // deliver the last partial packet before audio_end
    if (micTurn.current !== turn) return;
    micTurn.current = null;
    setMicActive(false);
    if (sendJson(turn.socket, { type: "audio_end" })) setAwaitingSince(Date.now());
  }, [discardMic]);

  const startMic = React.useCallback(async () => {
    const socket = socketRef.current;
    if (micTurn.current) return;
    if (!socket || socket.readyState !== WebSocket.OPEN) {
      appendSystemMessage("Microphone unavailable while the dashboard socket is offline.");
      return;
    }

    setActiveTab("log");
    const turn = { audio: new PushToTalkAudio(), socket, started: false, ending: false };
    micTurn.current = turn;
    try {
      await turn.audio.start(
        (frame) => {
          if (micTurn.current === turn && turn.started && socket.readyState === WebSocket.OPEN) socket.send(frame);
        },
        () => {
          if (micTurn.current === turn) void stopMic();
        }
      );
      // audio_start releases a human STOP. Permission and setup must succeed
      // first, with no intervening operator action or socket replacement.
      if (micTurn.current !== turn) return;
      if (!sendJson(socket, { type: "audio_start" })) {
        discardMic();
        return;
      }
      turn.started = true;
      setLatencyMs(null);
      setMicActive(true);
    } catch (error) {
      if (micTurn.current !== turn) return;
      discardMic();
      appendSystemMessage(error instanceof Error ? error.message : "Could not start microphone.");
    }
  }, [appendSystemMessage, discardMic, stopMic]);

  React.useEffect(() => {
    if (!settings.voice) void stopMic();
  }, [settings.voice, stopMic]);

  React.useEffect(() => {
    if (typeof window === "undefined" || !("WebSocket" in window)) {
      setConnection("disconnected");
      return;
    }

    let cancelled = false;
    let reconnectTimer: ReturnType<typeof setTimeout> | undefined;

    function connect() {
      setConnection("connecting");
      const socket = new WebSocket(buildWebSocketUrl(window.location.protocol, window.location.host, getDashboardToken()));
      socketRef.current = socket;

      socket.onopen = () => {
        if (!cancelled) {
          setConnection("connected");
        }
      };

      socket.onmessage = (event) => {
        if (typeof event.data !== "string") {
          return;
        }
        let payload: DashboardMessage;
        try {
          payload = JSON.parse(event.data) as DashboardMessage;
        } catch {
          appendSystemMessage("Dashboard received an unreadable socket payload.");
          return;
        }

        if (payload.type === "operator_result") {
          if (micTurn.current && !micTurn.current.started) discardMic();
          setAwaitingSince(null);
        }
        if (payload.type === "frame") {
          frameCountRef.current += 1;
          frameLoopRef.current?.markFrameReceived();
        }
        if (payload.type === "metric") {
          const metric = payload as { name?: string; value?: number };
          const { name, value } = metric;
          if (
            (name === "voice_latency_ms" || name === "first_tool_ms") &&
            typeof value === "number" &&
            Number.isFinite(value) &&
            value >= 0
          ) {
            if (name === "voice_latency_ms") setLatencyMs(value);
            setLatencies((history) => ({ ...history, [name]: [...history[name].slice(-49), value] }));
          }
          return;
        }
        if (payload.type === "chat") {
          const role = (payload as { role?: string }).role;
          if (role === "assistant" || role === "system") {
            setAwaitingSince(null);
          }
        }
        setModel((current) => reduceDashboardMessage(current, payload));
      };

      socket.onerror = () => {
        if (!cancelled) {
          setConnection("disconnected");
        }
      };

      socket.onclose = () => {
        if (socketRef.current === socket) {
          discardMic();
          setModel((current) => ({ ...current, frameSrc: undefined }));
          setLatencyMs(null);
          setAwaitingSince(null);
          socketRef.current = null;
        }
        if (!cancelled) {
          setConnection("disconnected");
          reconnectTimer = setTimeout(connect, 1800);
        }
      };
    }

    connect();

    return () => {
      cancelled = true;
      if (reconnectTimer) {
        clearTimeout(reconnectTimer);
      }
      discardMic();
      socketRef.current?.close();
      socketRef.current = null;
    };
  }, [appendSystemMessage, discardMic]);

  React.useEffect(() => {
    if (typeof fetch !== "function") {
      return;
    }

    const controller = new AbortController();

    async function refresh() {
      try {
        setVideoStatus(await fetchVideoStatus(controller.signal));
      } catch {
        if (!controller.signal.aborted) {
          setVideoStatus({ active: false });
        }
      }
    }

    refresh();
    const timer = setInterval(refresh, 2500);

    return () => {
      controller.abort();
      clearInterval(timer);
    };
  }, []);

  React.useEffect(() => {
    if (typeof fetch !== "function") {
      return;
    }

    const controller = new AbortController();

    async function refresh() {
      try {
        const traces = await fetchTraces(50, controller.signal);
        setModel((current) => mergeFetchedTraces(current, traces));
      } catch {
        // Traces are optional; keep the dashboard quiet when tracing is disabled.
      }
    }

    refresh();
    const timer = setInterval(refresh, 5000);

    return () => {
      controller.abort();
      clearInterval(timer);
    };
  }, []);

  // Request video frames only while connected, streaming, and camera is enabled.
  React.useEffect(() => {
    if (connection !== "connected" || !videoStatus.active || !settings.camera) {
      return;
    }

    // 30 fps target with one in-flight request to avoid stale frame queues.
    const loop = createFrameRequestLoop({
      sendFrameRequest: () => sendJson(socketRef.current, { type: "get_frame" }),
      isVisible: () => document.visibilityState !== "hidden"
    });
    frameLoopRef.current = loop;

    return () => {
      loop.stop();
      if (frameLoopRef.current === loop) {
        frameLoopRef.current = null;
      }
    };
  }, [connection, videoStatus.active, settings.camera]);

  // Frames-per-second meter (counts frame payloads over a 1s window).
  React.useEffect(() => {
    const timer = setInterval(() => {
      if (!frameCountRef.current) {
        setModel((current) => (current.frameSrc ? { ...current, frameSrc: undefined } : current));
      }
      setFps(frameCountRef.current);
      frameCountRef.current = 0;
    }, 1000);
    return () => clearInterval(timer);
  }, []);

  React.useEffect(() => {
    if (awaitingSince === null) {
      return;
    }
    const timer = setTimeout(() => setAwaitingSince(null), AWAIT_REPLY_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, [awaitingSince]);

  const position = getPositionParts(model.state);
  const isFlying = getStateMetric<boolean>(model.state, "is_flying", false);

  // Grow the flight trail from the dead-reckoned position the server pushes.
  React.useEffect(() => {
    setTrail((current) => appendTrail(current, { x: position.x, y: position.y }, isFlying));
  }, [position.x, position.y, isFlying]);

  // keepHold: camera-only requests (Observe) must not lift an operator STOP.
  const sendCommand = React.useCallback(
    (text: string, keepHold = false) => {
      setLatencyMs(null);
      if (micTurn.current && !micTurn.current.started) discardMic();
      const payload = keepHold ? { type: "command", text, keep_hold: true } : { type: "command", text };
      const sent = sendJson(socketRef.current, payload);
      if (!sent) {
        appendSystemMessage("Command not sent — the dashboard socket is offline.");
        return;
      }
      setAwaitingSince(Date.now());
    },
    [appendSystemMessage, discardMic]
  );

  // Direct operator control — bypasses the AI entirely.
  const sendOperatorAction = React.useCallback(
    (action: OperatorAction, args?: OperatorArgs) => {
      if (micTurn.current && !micTurn.current.started) discardMic();
      if (sendOperator(socketRef.current, action, args)) {
        return;
      }
      const label = describeOperatorAction(action, args as Record<string, unknown> | undefined);
      const safetyCritical = action === "hover" || action === "land" || action === "emergency_stop";
      setModel((current) =>
        pushAlert(
          reduceDashboardMessage(current, {
            type: "chat",
            role: "system",
            text: `${label} not sent — the dashboard socket is offline.`
          }),
          {
            level: safetyCritical ? "critical" : "warning",
            code: "socket_offline",
            message: `${label} NOT sent — the dashboard is offline and cannot reach the drone.`
          }
        )
      );
    },
    [discardMic]
  );

  const handleStop = React.useCallback(() => sendOperatorAction("hover"), [sendOperatorAction]);
  const handleLand = React.useCallback(() => sendOperatorAction("land"), [sendOperatorAction]);
  const handleResume = React.useCallback(() => sendOperatorAction("resume"), [sendOperatorAction]);
  const handleDismissAlert = React.useCallback((id: string) => {
    setModel((current) => dismissAlert(current, id));
  }, []);

  useOperatorHotkeys({ onStop: handleStop, onLand: handleLand });

  const snapshot = React.useMemo<DashboardSnapshot>(
    () => ({
      mode: model.mode,
      simulated: model.simulated,
      connection,
      state: model.state,
      videoStatus,
      tools: model.tools,
      traces: model.traces
    }),
    [connection, model.mode, model.simulated, model.state, model.tools, model.traces, videoStatus]
  );

  const battery = getStateMetric<number | undefined>(model.state, "battery_pct", undefined);
  const heading = getStateMetric<number | undefined>(model.state, "heading_deg", undefined);
  const height = getStateMetric<number | undefined>(model.state, "height_cm", isFlying ? position.z : undefined);
  const speed = getStateMetric<number | undefined>(model.state, "speed_cms", undefined);
  const flightSeconds = getStateMetric<number | undefined>(model.state, "flight_duration_s", undefined);
  const connected = connection === "connected";
  const linkLost = isLinkLost(model.state);
  const operatorHold = isOperatorHold(model.state);
  const checks = preflightChecks({
    connected,
    simulated: model.simulated,
    linkLost,
    battery,
    video: connected && videoStatus.active && settings.camera && !!model.frameSrc,
    mode: model.mode,
    operatorHold
  });

  const suggest = React.useCallback((text: string) => {
    setDraft(text);
    composerInputRef.current?.focus();
  }, []);

  return (
    <div className="flight-console">
      <a
        href="#camera"
        className="sr-only rounded-md bg-card px-3 py-2 text-sm font-medium shadow-overlay focus:not-sr-only focus:fixed focus:start-4 focus:top-4 focus:z-50"
      >
        Skip to camera
      </a>
      <TopBar
        connection={connection}
        simulated={model.simulated}
        mode={model.mode}
        flying={isFlying}
        linkLost={linkLost}
        operatorHold={operatorHold}
        battery={battery}
        flightSeconds={flightSeconds}
        settings={<SettingsMenu settings={settings} onChange={setSetting} />}
      />

      {/* DOM order is reading order: camera and flight data, conversation, then controls. */}
      <div className="workspace">
        <main id="camera" tabIndex={-1} className="deck-view outline-none">
          <SafetyBanners operatorHold={operatorHold} onResume={handleResume} />
          <div className="instrument surface">
            <VideoStage
              simulated={model.simulated}
              position={position}
              heading={heading}
              trail={trail}
              onInspect={
                connected && (model.mode === "live" || model.mode === "legacy")
                  ? () => {
                      setActiveTab("log");
                      sendCommand("check frame", true);
                    }
                  : undefined
              }
              frameSrc={connected ? model.frameSrc : undefined}
              videoStatus={videoStatus}
              cameraOn={settings.camera}
              fps={settings.showFps ? fps : null}
              latencyMs={settings.showLatency ? latencyMs : null}
              linkLost={linkLost}
            />
            <FlightData x={position.x} y={position.y} heading={heading} height={height} speed={speed} />
          </div>
        </main>

        <section aria-label="Conversation" className="surface conversation flex min-h-0 flex-col overflow-hidden">
          <Tabs value={activeTab} onValueChange={setActiveTab} className="flex min-h-0 flex-1 flex-col gap-0">
            <div className="log-tabs">
              <TabsList variant="line">
                <TabsTrigger value="log">
                  <MessagesSquare />
                  Mission log
                </TabsTrigger>
                <TabsTrigger value="traces">
                  <Activity />
                  Traces
                </TabsTrigger>
                <TabsTrigger value="systems">
                  <SlidersHorizontal />
                  Systems
                </TabsTrigger>
              </TabsList>
            </div>
            <TabsContent value="log" className="mt-0 min-h-0 data-[state=active]:flex data-[state=active]:flex-col">
              <MissionLog messages={model.messages} tools={model.tools} onSuggest={suggest} manual={model.mode === "manual"} />
            </TabsContent>
            <TabsContent value="traces" className="mt-0 min-h-0 overflow-y-auto overscroll-contain">
              <TracePanel traces={model.traces} />
            </TabsContent>
            <TabsContent value="systems" className="mt-0 min-h-0 overflow-y-auto overscroll-contain">
              <SystemPanels latencies={latencies} snapshot={snapshot} micActive={micActive} />
            </TabsContent>
          </Tabs>
          <Composer
            value={draft}
            onChange={setDraft}
            onSend={(text) => {
              setActiveTab("log");
              sendCommand(text);
            }}
            onMicStart={startMic}
            onMicStop={stopMic}
            micActive={micActive}
            awaitingReply={awaitingSince !== null}
            manual={model.mode === "manual"}
            voiceEnabled={settings.voice && model.mode === "live"}
            inputRef={composerInputRef}
          />
        </section>

        <aside aria-label="Controls" className="flight-sidebar">
          {/* Safety never folds: Space/Esc are ignored while typing, so this Stop must stay one click away. */}
          <Panel title="Safety">
            <EmergencyControls onOperator={sendOperatorAction} connected={connected} />
          </Panel>
          <Panel title="Manual flight" collapsibleId="manual-flight">
            <FlightControls
              onOperator={sendOperatorAction}
              onCommand={sendCommand}
              manual={model.mode === "manual"}
              flying={isFlying}
              battery={battery}
            />
          </Panel>
          <Panel
            title={isFlying ? "Flight checks" : "Pre-flight checks"}
            aside={<VerdictBadge flying={isFlying} simulated={model.simulated} verdict={preflightVerdict(checks)} />}
            collapsibleId="checks"
          >
            <PreflightList checks={checks} />
          </Panel>
        </aside>
      </div>

      <QuickSafetyBar onOperator={sendOperatorAction} />
      <SafetyAlerts alerts={model.alerts} onDismiss={handleDismissAlert} />
    </div>
  );
}

/** Applies the theme to <html> and follows the system setting when asked to. */
function useTheme(theme: Theme) {
  React.useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
      return;
    }
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const root = document.documentElement;

    const apply = () => {
      const dark = theme === "dark" || (theme === "system" && media.matches);
      if (root.classList.contains("dark") === dark) {
        return;
      }
      // Swap every color at once instead of letting each transition fire.
      root.classList.add("theme-switching");
      root.classList.toggle("dark", dark);
      void window.getComputedStyle(root).opacity;
      requestAnimationFrame(() => root.classList.remove("theme-switching"));
    };

    apply();
    if (theme !== "system") {
      return;
    }
    media.addEventListener("change", apply);
    return () => media.removeEventListener("change", apply);
  }, [theme]);
}

const THEMES: Array<{ value: Theme; label: string; icon: LucideIcon }> = [
  { value: "system", label: "System", icon: Monitor },
  { value: "light", label: "Light", icon: Sun },
  { value: "dark", label: "Dark", icon: Moon }
];

function SettingsMenu({
  settings,
  onChange
}: {
  settings: Settings;
  onChange: <K extends keyof Settings>(key: K, value: Settings[K]) => void;
}) {
  const toggles: Array<{ key: "camera" | "voice" | "showLatency" | "showFps"; label: string; hint: string }> = [
    { key: "camera", label: "Show camera feed", hint: "Hiding it also stops frame requests." },
    { key: "voice", label: "Voice messages", hint: "Shows the microphone button." },
    { key: "showLatency", label: "Show AI response time", hint: "Over the camera view." },
    { key: "showFps", label: "Show frame rate", hint: "Over the camera view." }
  ];

  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button variant="ghost" size="icon" aria-label="Display settings">
          <Settings aria-hidden="true" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="flex w-80 flex-col gap-5">
        <p className="text-sm font-semibold">Display settings</p>

        <fieldset>
          <legend className="text-[13px] font-medium">Theme</legend>
          <div className="mt-2 grid grid-cols-3 gap-0.5 rounded-lg bg-muted p-0.5">
            {THEMES.map(({ value, label, icon: Icon }) => (
              <label key={value} className="relative">
                <input
                  type="radio"
                  name="theme"
                  value={value}
                  checked={settings.theme === value}
                  onChange={() => onChange("theme", value)}
                  className="peer sr-only"
                />
                <span className="flex cursor-pointer items-center justify-center gap-1.5 rounded-md py-1.5 text-[13px] text-muted-foreground transition-[background-color,color] duration-150 peer-checked:bg-card peer-checked:font-medium peer-checked:text-foreground peer-checked:shadow-border peer-focus-visible:ring-[3px] peer-focus-visible:ring-ring/50 hover:text-foreground">
                  <Icon className="size-3.5" aria-hidden="true" />
                  {label}
                </span>
              </label>
            ))}
          </div>
        </fieldset>

        <div className="flex flex-col gap-4">
          {toggles.map(({ key, label, hint }) => (
            <div key={key} className="flex items-start justify-between gap-3">
              <Label htmlFor={`set-${key}`} className="flex-col items-start gap-0.5 font-normal">
                <span className="text-sm">{label}</span>
                <span className="text-[13px] text-muted-foreground">{hint}</span>
              </Label>
              <Switch
                id={`set-${key}`}
                checked={settings[key]}
                onCheckedChange={(value) => onChange(key, value)}
                className="mt-0.5"
              />
            </div>
          ))}
        </div>
      </PopoverContent>
    </Popover>
  );
}
