import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
  TourProvider,
  memoryStorage,
  resolveTarget,
  useEngine,
  type CardProps,
  type EventHandler,
  type TourConfig,
} from '@tourkit/react';
import { useNotifications } from './Notifications.js';

/** A presentation-only chapter derived from safe app state. No handler, proof or mutation belongs here. */
export interface DemoTourStage {
  id: string;
  title: string;
  instruction: string;
  actionTarget: string;
  points: { target: string | null; title: string; body: string }[];
  complete?: boolean;
  waiting?: boolean;
}
type Mode = 'off' | 'tour' | 'task';
interface Guide {
  stage?: DemoTourStage;
  busy: boolean;
  enabled: boolean;
  mode: Mode;
  report: (stage: DemoTourStage | undefined, busy: boolean) => void;
  start: () => void;
  pause: (target?: string) => void;
  end: (finished?: boolean) => void;
  quiet: { current: number };
  focus: { current: HTMLElement | string | null };
}
const Context = createContext<Guide | null>(null);
const theme = {
  accent: '#24533f',
  zIndex: 2000,
  card: { maxWidth: 370, background: '#ffffff' },
  scrim: { color: '#10291e', opacity: 0.52 },
  ring: { show: false },
  arrow: { show: false },
  motion: { morph: 0, travel: 0, fade: 0 },
};
const slots = { Card: GuideCard };
function useGuide() {
  const guide = useContext(Context);
  if (!guide) throw new Error('DemoTourProvider is required');
  return guide;
}

/** Owns an opt-in TourKit session in memory. Chapters teach the current task; they never execute it. */
export function DemoTourProvider({
  children,
  evidenceMode = 'preview',
}: {
  children: ReactNode;
  evidenceMode?: 'preview' | 'sandbox';
}) {
  const [current, setCurrent] = useState<{
    signature: string;
    stage?: DemoTourStage;
    busy: boolean;
  }>({ signature: '', busy: true });
  const [enabled, setEnabled] = useState(false),
    [mode, setMode] = useState<Mode>('off'),
    [container, setContainer] = useState<HTMLDialogElement | null>(null);
  const [storage] = useState(memoryStorage);
  const opener = useRef<HTMLElement | null>(null),
    focus = useRef<HTMLElement | string | null>(null),
    quiet = useRef(0),
    previous = useRef('');
  const { notify } = useNotifications();
  const report = useCallback(
    (stage: DemoTourStage | undefined, busy: boolean) => {
      const signature = JSON.stringify([stage, busy]);
      setCurrent((old) =>
        old.signature === signature ? old : { signature, stage, busy },
      );
    },
    [],
  );
  const start = () => {
    opener.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    setEnabled(true);
    setMode('tour');
  };
  const pause = (target?: string) => {
    focus.current =
      target ??
      (container && !container.contains(opener.current)
        ? container.querySelector<HTMLElement>('button')
        : opener.current);
    setMode('task');
  };
  const end = (finished = false) => {
    focus.current =
      container && !container.contains(opener.current)
        ? container.querySelector<HTMLElement>('button')
        : opener.current;
    setEnabled(false);
    setMode('off');
    notify({
      kind: 'info',
      title: finished ? 'Guided Tour Finished' : 'Guided Tour Ended',
      message: finished
        ? evidenceMode === 'preview'
          ? 'The guide is finished. Saved synthetic records determine the demo outcome; no real assets moved.'
          : 'The guide is finished. Only the authoritative payment record determines the outcome; authorization and wallet signing remain separate.'
        : 'Your saved records and entered values are unchanged. Start the tour again whenever you need it.',
      key: 'demo-tour',
    });
  };
  useEffect(() => {
    const update = () => {
      const next =
        Array.from(
          document.querySelectorAll<HTMLDialogElement>('dialog[open]'),
        ).at(-1) ?? null;
      setContainer((old) => (old === next ? old : next));
    };
    const observer = new MutationObserver(update);
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['open'],
    });
    update();
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    if (current.busy || !current.stage) return;
    if (previous.current !== current.stage.id) {
      previous.current = current.stage.id;
      if (enabled) setMode(current.stage.waiting ? 'task' : 'tour');
    }
  }, [current, enabled]);
  const config = useMemo<TourConfig>(
    () => ({
      id: `demo:${current.stage?.id ?? 'loading'}`,
      version: 1,
      steps:
        current.stage?.points.map((point, index) => ({
          ...point,
          id: `point-${index}`,
          interaction: 'block',
          scroll: { behavior: 'auto', block: 'center' },
          gateTimeoutMs: 3000,
          onGateTimeout: 'abort',
        })) ?? [],
    }),
    [current.stage],
  );
  const onEvent: EventHandler = (event) => {
    if (event === 'target:timeout') {
      setMode('task');
      notify({
        kind: 'error',
        title: 'Tour Target Unavailable',
        message:
          'The expected control is not visible. Close unrelated dialogs or return to the current task, then resume the tour.',
        key: 'demo-tour-target',
      });
    } else if (event === 'tour:complete') {
      if (current.stage?.complete) end(true);
      else pause(current.stage?.actionTarget);
    } else if (event === 'tour:abort' && quiet.current === 0) {
      pause();
    }
  };
  return (
    <Context.Provider
      value={{
        stage: current.stage,
        busy: current.busy,
        enabled,
        mode,
        report,
        start,
        pause,
        end,
        quiet,
        focus,
      }}
    >
      <TourProvider
        tours={[config]}
        storage={storage}
        theme={theme}
        components={slots}
        container={container}
        onEvent={onEvent}
      >
        {children}
        <TourController config={config} container={container} />
      </TourProvider>
    </Context.Provider>
  );
}

function TourController({
  config,
  container,
}: {
  config: TourConfig;
  container: HTMLDialogElement | null;
}) {
  const { stage, busy, mode, quiet, focus } = useGuide();
  const engine = useEngine();
  useEffect(() => {
    const target = stage ? resolveTarget(stage.actionTarget, new Map()) : null;
    const blocked = container && (!target || !container.contains(target));
    if (mode !== 'tour' || busy || !stage || blocked) {
      quiet.current++;
      void engine.stop().finally(() => {
        quiet.current--;
        const destination = focus.current;
        focus.current = null;
        requestAnimationFrame(() => {
          const node =
            typeof destination === 'string'
              ? resolveTarget(destination, new Map())
              : destination;
          if (!(node instanceof HTMLElement) || !node.isConnected) return;
          if (!node.matches('button,input,select,a[href],textarea,[tabindex]'))
            node.tabIndex = -1;
          node.focus({ preventScroll: true });
          if (typeof destination === 'string')
            node.scrollIntoView({ block: 'center', behavior: 'instant' });
        });
      });
      return;
    }
    // Debounce transient pending projections; the app's existing bounded polling owns result reads.
    const timer = setTimeout(() => void engine.start(config.id), 200);
    return () => clearTimeout(timer);
  }, [engine, config, container, mode, busy, stage, quiet, focus]);
  return null;
}

function GuideCard({
  step,
  index,
  total,
  isFirst,
  isLast,
  next,
  prev,
  placement,
}: CardProps) {
  const { stage, pause, end } = useGuide();
  const card = useRef<HTMLDivElement>(null);
  // Large highlights can leave too little room on either side. Clamp the documented
  // card wrapper using the slot's placement and actual dimensions, including on resize.
  useLayoutEffect(() => {
    const wrap = card.current?.closest<HTMLElement>(
      '[data-tourkit="card-wrap"]',
    );
    if (!wrap) return;
    const measure = () => {
      wrap.style.setProperty('--tour-left', `${placement.left}px`);
      wrap.style.setProperty('--tour-top', `${placement.top}px`);
      wrap.style.setProperty('--tour-card-width', `${wrap.offsetWidth}px`);
      wrap.style.setProperty('--tour-card-height', `${wrap.offsetHeight}px`);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(wrap);
    return () => observer.disconnect();
  }, [placement.left, placement.top]);
  return (
    <div
      ref={card}
      className="demo-tour-card"
      data-demo-tour-stage={stage?.id}
      data-demo-tour-index={index}
    >
      <div className="demo-tour-card-heading">
        <p className="eyebrow">
          GUIDED DEMO · {index + 1} OF {total}
        </p>
        <button
          className="quiet"
          aria-label="End Guided Tour"
          onClick={() => end()}
        >
          ×
        </button>
      </div>
      <p className="demo-tour-chapter">{stage?.title}</p>
      <h2>{step.title}</h2>
      <p>{step.body}</p>
      {isLast && !stage?.complete && (
        <p className="demo-tour-task">{stage?.instruction}</p>
      )}
      <div className="demo-tour-actions">
        <button className="secondary" disabled={isFirst} onClick={prev}>
          Back
        </button>
        <button
          onClick={
            isLast
              ? () => (stage?.complete ? end(true) : pause(stage?.actionTarget))
              : next
          }
        >
          {isLast
            ? stage?.complete
              ? 'Finish Guided Tour'
              : 'Try This Step'
            : 'Next'}
        </button>
      </div>
      <button className="quiet demo-tour-pause" onClick={() => pause()}>
        Pause Tour
      </button>
    </div>
  );
}

/** Publishes presentation data only. Stable serialization prevents snapshot polling from restarting an unchanged chapter. */
export function useDemoTour(stage: DemoTourStage | undefined, busy: boolean) {
  const { report } = useGuide();
  const signature = JSON.stringify(stage);
  useEffect(() => report(stage, busy), [report, signature, busy]);
}

/** A normal-flow launcher after the workspace; it stays available while the user performs the highlighted task. */
export function TourControls() {
  const { stage, busy, enabled, mode, start, end } = useGuide();
  return (
    <section className="demo-tour-controls" aria-label="Guided Tour">
      <div>
        <h2>
          {enabled
            ? (stage?.title ?? 'Your Guided Tour')
            : 'Want a Guided Tour?'}
        </h2>
        <p>
          {enabled
            ? stage?.instruction
            : 'Follow each field, review and role handoff. You perform every action; the tour explains what comes next.'}
        </p>
        {enabled && (
          <small>
            {mode === 'tour'
              ? 'Guide open · Escape pauses it.'
              : 'Tour paused for your task. It continues when the saved state changes.'}
          </small>
        )}
      </div>
      <div className="actions">
        <button
          className="secondary"
          disabled={busy || !stage || mode === 'tour'}
          onClick={start}
        >
          {enabled ? 'Resume Guided Tour' : 'Start Guided Tour'}
        </button>
        {enabled && (
          <button className="quiet" onClick={() => end()}>
            End Tour
          </button>
        )}
      </div>
    </section>
  );
}

/** A safe common first chapter; choosing a fixture identity remains an explicit application action. */
export function welcomeTour(
  title: string,
  actor: string,
  flow: string,
): DemoTourStage {
  return {
    id: 'welcome',
    title,
    instruction:
      'Choose the recommended demo role to begin. No external account or keys are needed.',
    actionTarget: `demo-role-${actor}`,
    points: [
      { target: null, title: 'Explore the Full Demo', body: flow },
      {
        target: `demo-role-${actor}`,
        title: 'Start with the Right Role',
        body: 'Try This Step closes the guide and focuses this role card. Select it yourself; the tour never signs in, approves or submits for you.',
      },
    ],
  };
}

/** Explains an existing, explicit fixture handoff without executing it or assigning any live permission. */
export function handoffTour(
  id: string,
  title: string,
  description: string,
): DemoTourStage {
  return {
    id,
    title,
    instruction:
      'Use the highlighted Continue button to change the synthetic role, then review the next task.',
    actionTarget: 'journey-next',
    points: [
      {
        target: '#journey-title',
        title: 'The Next Role Has a Separate Job',
        body: description,
      },
      {
        target: 'journey-next',
        title: 'Continue as the Next Demo Role',
        body: 'Saved records stay in place. This preview tool changes the fixture session; it does not grant staff or signing authority in a real application.',
      },
    ],
  };
}
