import uPlot from "uplot";
import "uplot/dist/uPlot.min.css";
import { ChevronLeft, ChevronRight } from "lucide-preact";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import { buildChartTimeline, chartDays, type ChartDay, type ChartGroup, type ChartTimeline } from "../lib/chartAdapters";
import { weatherCodeLabel } from "../lib/nowcast";
import { locationNow } from "../lib/scoringEngine";
import type { OpenMeteoResponse, VariableSelection } from "../lib/types";

interface WeatherChartsProps {
  forecast: OpenMeteoResponse;
  selection: VariableSelection;
  dates: readonly string[];
  selectedDate: string | null;
  overview: boolean;
  onDayChange: (date: string) => void;
  onOverview: () => void;
}

const HOUR = 3600;

interface Palette {
  series: string[];
  axis: string;
  grid: string;
  now: string;
  cursor: string;
  wet: string;
  night: string;
}

function cssVar(name: string, fallback: string): string {
  if (typeof document === "undefined") return fallback;
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;
}

function readPalette(): Palette {
  return {
    series: [cssVar("--blue", "#15616d"), cssVar("--orange", "#c8791a"), cssVar("--green-2", "#2d7d46"), cssVar("--rose", "#b83256")],
    axis: cssVar("--muted", "#5f6c65"),
    grid: cssVar("--line-soft", "rgba(31, 57, 48, 0.09)"),
    now: cssVar("--rose", "#b83256"),
    cursor: cssVar("--ink", "#13231d"),
    wet: cssVar("--chart-wet", "rgba(21, 97, 109, 0.12)"),
    night: cssVar("--chart-night", "rgba(19, 35, 29, 0.06)")
  };
}

/** Re-reads chart colors when the system switches between light and dark mode. */
function usePalette(): Palette {
  const [palette, setPalette] = useState(readPalette);
  useEffect(() => {
    const query = window.matchMedia?.("(prefers-color-scheme: dark)");
    const update = () => setPalette(readPalette());
    query?.addEventListener("change", update);
    // The header theme switch sets data-theme on <html>; repaint the charts when it changes.
    const observer = new MutationObserver(update);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    return () => {
      query?.removeEventListener("change", update);
      observer.disconnect();
    };
  }, []);
  return palette;
}

const weekdayFormat = new Intl.DateTimeFormat("en", { weekday: "short", timeZone: "UTC" });
const monthDayFormat = new Intl.DateTimeFormat("en", { month: "short", day: "numeric", timeZone: "UTC" });

function dayLabel(stamp: number): string {
  const date = new Date(stamp * 1000);
  return `${weekdayFormat.format(date)} ${date.getUTCDate()}`;
}

function tickLabel(stamp: number): string {
  const date = new Date(stamp * 1000);
  const hour = date.getUTCHours();
  return hour === 0 ? dayLabel(stamp) : `${`${hour}`.padStart(2, "0")}:00`;
}

function formatNumber(value: number): string {
  if (Math.abs(value) >= 100) return `${Math.round(value)}`;
  return `${Math.round(value * 10) / 10}`;
}

function formatValue(value: number | null, unit: string): string {
  if (value === null) return "–";
  const spacer = unit === "%" || unit.startsWith("°") ? "" : " ";
  return `${formatNumber(value)}${spacer}${unit}`;
}

interface PanelProps {
  group: ChartGroup;
  timeline: ChartTimeline;
  palette: Palette;
  index: number;
  nowIndex: number;
  range: [number, number];
  onIndex: (index: number, openDay?: boolean) => void;
  onStep: (offset: number) => void;
}

function ChartPanel({ group, timeline, palette, index, nowIndex, range, onIndex, onStep }: PanelProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const plotRef = useRef<uPlot | null>(null);
  const indexRef = useRef(index);
  const rangeRef = useRef(range);
  const onIndexRef = useRef(onIndex);
  const onStepRef = useRef(onStep);
  indexRef.current = index;
  rangeRef.current = range;
  onIndexRef.current = onIndex;
  onStepRef.current = onStep;

  useEffect(() => {
    const element = containerRef.current;
    if (!element) return undefined;
    const height = () => window.matchMedia("(max-width: 760px)").matches ? 170 : 210;
    const { stamps } = timeline;
    const [leftUnit, rightUnit] = group.scales;

    const scales: uPlot.Scales = { x: { time: true } };
    group.scales.forEach((unit) => {
      const hasBars = group.series.some((series) => series.scale === unit && series.kind === "bars");
      if (unit === "%") scales[unit] = { range: [0, 100] };
      else if (hasBars) scales[unit] = { range: (_u, _min, max) => [0, Math.max(1, max)] };
      else scales[unit] = {};
    });

    const axes: uPlot.Axis[] = [
      {
        stroke: palette.axis,
        grid: { stroke: palette.grid },
        ticks: { stroke: palette.grid },
        space: 64,
        values: (_u, splits) => splits.map((value) => tickLabel(value))
      },
      {
        scale: leftUnit,
        stroke: palette.axis,
        grid: { stroke: palette.grid },
        ticks: { show: false },
        size: 48,
        values: (_u, splits) => splits.map((value) => `${formatNumber(value)}${leftUnit === "%" ? "%" : ""}`)
      }
    ];
    if (rightUnit) {
      axes.push({
        scale: rightUnit,
        side: 1,
        stroke: palette.axis,
        grid: { show: false },
        ticks: { show: false },
        size: 44,
        values: (_u, splits) => splits.map((value) => `${formatNumber(value)}${rightUnit === "%" ? "%" : ""}`)
      });
    }

    const bars = uPlot.paths.bars?.({ size: [0.7, 14] });
    const series: uPlot.Series[] = [
      {},
      ...group.series.map((item, seriesIndex) => {
        const color = palette.series[seriesIndex % palette.series.length];
        return item.kind === "bars"
          ? { label: item.label, scale: item.scale, stroke: color, fill: color, width: 0, paths: bars, points: { show: false } }
          : { label: item.label, scale: item.scale, stroke: color, width: 2, points: { show: false }, spanGaps: true };
      })
    ];

    const xAt = (u: uPlot, stamp: number) => u.valToPos(stamp, "x", true);

    const options: uPlot.Options = {
      width: Math.max(1, element.clientWidth),
      height: height(),
      padding: [8, rightUnit ? 4 : 12, 0, 0],
      tzDate: (stamp) => uPlot.tzDate(new Date(stamp * 1000), "Etc/UTC"),
      legend: { show: false },
      cursor: { show: false },
      scales,
      axes,
      series,
      hooks: {
        drawClear: [
          (u) => {
            const { ctx, bbox } = u;
            const [min, max] = rangeRef.current;
            ctx.save();
            stamps.forEach((stamp, i) => {
              if (stamp + HOUR <= min || stamp >= max) return;
              const x0 = xAt(u, Math.max(stamp, min));
              const width = xAt(u, Math.min(stamp + HOUR, max)) - x0;
              if (timeline.night[i]) {
                ctx.fillStyle = palette.night;
                ctx.fillRect(x0, bbox.top, width, bbox.height);
              }
              if (timeline.wet[i]) {
                ctx.fillStyle = palette.wet;
                ctx.fillRect(x0, bbox.top, width, bbox.height);
              }
            });
            ctx.restore();
          }
        ],
        draw: [
          (u) => {
            const { ctx, bbox } = u;
            const ratio = devicePixelRatio || 1;
            ctx.save();
            ctx.beginPath();
            ctx.rect(bbox.left, bbox.top, bbox.width, bbox.height);
            ctx.clip();
            const [min, max] = rangeRef.current;
            if (stamps[nowIndex] >= min && stamps[nowIndex] < max) {
              const x = Math.round(xAt(u, stamps[nowIndex]));
              ctx.strokeStyle = palette.now;
              ctx.lineWidth = 1.5 * ratio;
              ctx.setLineDash([4 * ratio, 4 * ratio]);
              ctx.beginPath();
              ctx.moveTo(x, bbox.top);
              ctx.lineTo(x, bbox.top + bbox.height);
              ctx.stroke();
            }
            const selected = indexRef.current;
            const x = Math.round(xAt(u, stamps[selected]));
            ctx.setLineDash([]);
            ctx.strokeStyle = palette.cursor;
            ctx.lineWidth = 1.5 * ratio;
            ctx.beginPath();
            ctx.moveTo(x, bbox.top);
            ctx.lineTo(x, bbox.top + bbox.height);
            ctx.stroke();
            group.series.forEach((item, seriesIndex) => {
              const value = item.values[selected];
              if (value == null || item.kind === "bars") return;
              const y = u.valToPos(value, item.scale, true);
              ctx.fillStyle = palette.series[seriesIndex % palette.series.length];
              ctx.beginPath();
              ctx.arc(x, y, 4 * ratio, 0, Math.PI * 2);
              ctx.fill();
            });
            ctx.restore();
          }
        ],
        ready: [
          (u) => {
            let start: { id: number; x: number; y: number } | null = null;
            const pick = (event: PointerEvent, openDay = false) => {
              const position = event.clientX - u.over.getBoundingClientRect().left;
              const index = u.posToIdx(position);
              if (index >= 0 && (index !== indexRef.current || openDay)) onIndexRef.current(index, openDay);
            };
            u.over.addEventListener("pointerdown", (event) => {
              if (!event.isPrimary || event.button !== 0) return;
              start = { id: event.pointerId, x: event.clientX, y: event.clientY };
              u.over.setPointerCapture(event.pointerId);
            });
            u.over.addEventListener("pointermove", (event) => {
              if (!start && event.pointerType === "mouse" && !event.buttons) pick(event);
            });
            u.over.addEventListener("pointerup", (event) => {
              if (start?.id !== event.pointerId) return;
              const dx = event.clientX - start.x;
              const dy = event.clientY - start.y;
              start = null;
              if (Math.abs(dx) >= 36 && Math.abs(dx) > Math.abs(dy) * 1.25) onStepRef.current(dx < 0 ? 1 : -1);
              else if (Math.hypot(dx, dy) < 10) pick(event, true);
            });
            u.over.addEventListener("lostpointercapture", () => { start = null; });
          }
        ]
      }
    };

    const data = [stamps, ...group.series.map((item) => item.values)] as uPlot.AlignedData;
    const plot = new uPlot(options, data, element);
    plot.setScale("x", { min: rangeRef.current[0], max: rangeRef.current[1] });
    plotRef.current = plot;

    const resizeObserver = new ResizeObserver(() => {
      plot.setSize({ width: Math.max(1, element.clientWidth), height: height() });
    });
    resizeObserver.observe(element);
    return () => {
      resizeObserver.disconnect();
      plot.destroy();
      plotRef.current = null;
    };
  }, [group, timeline, palette, nowIndex]);

  useEffect(() => {
    plotRef.current?.setScale("x", { min: range[0], max: range[1] });
  }, [range[0], range[1]]);

  useEffect(() => {
    plotRef.current?.redraw(false, false);
  }, [index]);

  return (
    <section className="chart-panel" aria-labelledby={`chart-${group.id}`}>
      <div className="chart-header">
        <h3 id={`chart-${group.id}`}>{group.title}</h3>
        <ul className="chart-legend">
          {group.series.map((item, seriesIndex) => (
            <li key={item.key}>
              <span
                className={`swatch ${item.kind === "bars" ? "is-bar" : ""}`}
                style={{ background: palette.series[seriesIndex % palette.series.length] }}
                aria-hidden="true"
              />
              {item.label} ({item.unit}){group.scales.length > 1 ? (item.scale === group.scales[1] ? " · right" : " · left") : ""}
            </li>
          ))}
        </ul>
      </div>
      <div ref={containerRef} className="uplot-wrap" role="img" aria-label={`${group.title} chart. Drag left or right to change day, or use the controls above.`} />
    </section>
  );
}

function Readout({ timeline, index }: { timeline: ChartTimeline; index: number }) {
  const code = timeline.codes[index];
  const items = timeline.groups.flatMap((group) => group.series);
  return (
    <div className="chart-readout" aria-live="polite">
      <p className="readout-condition">
        {typeof code === "number" ? weatherCodeLabel(code) : timeline.wet[index] ? "Wet" : "Dry"}
        {timeline.wet[index] ? <span className="readout-tag is-wet">Wet hour</span> : null}
        {timeline.night[index] ? <span className="readout-tag">Night</span> : null}
      </p>
      <dl>
        {items.map((item) => {
          const value = item.values[index] ?? null;
          const description = item.interpretation(value);
          return (
            <div key={item.key}>
              <dt>{item.label}</dt>
              <dd>
                {formatValue(value, item.unit)}
                {description !== "Forecast value" ? <small>{description}</small> : null}
              </dd>
            </div>
          );
        })}
      </dl>
    </div>
  );
}

function ChartDateNav({ days, active, today, onPick, onStep }: {
  days: ChartDay[];
  active: number;
  today: string | undefined;
  onPick: (day: ChartDay) => void;
  onStep: (offset: number) => void;
}) {
  const railRef = useRef<HTMLDivElement>(null);
  const date = days[active].date;

  useLayoutEffect(() => {
    const rail = railRef.current;
    const button = rail?.querySelector<HTMLButtonElement>('button[aria-pressed="true"]');
    if (!rail || !button) return;
    const left = button.offsetLeft;
    const right = left + button.offsetWidth;
    if (left < rail.scrollLeft) rail.scrollLeft = left;
    else if (right > rail.scrollLeft + rail.clientWidth) rail.scrollLeft = right - rail.clientWidth;
  }, [date]);

  return (
    <div className="chart-date-nav" role="group" aria-label="Forecast day">
      <button type="button" className="icon-button" onClick={() => onStep(-1)} disabled={active === 0} aria-label="Previous day" title="Previous day">
        <ChevronLeft size={20} aria-hidden="true" />
      </button>
      <div className="chart-date-rail" ref={railRef}>
        {days.map((day, i) => {
          const value = new Date(`${day.date}T00:00:00Z`);
          const selected = i === active;
          const weekday = day.date === today ? "Today" : weekdayFormat.format(value);
          const label = monthDayFormat.format(value);
          return (
            <button type="button" key={day.date} aria-pressed={selected} onClick={() => onPick(day)}>
              <strong>{weekday}</strong>
              <span>{label}</span>
            </button>
          );
        })}
      </div>
      <button type="button" className="icon-button" onClick={() => onStep(1)} disabled={active === days.length - 1} aria-label="Next day" title="Next day">
        <ChevronRight size={20} aria-hidden="true" />
      </button>
    </div>
  );
}

export default function WeatherCharts({ forecast, selection, dates, selectedDate, overview, onDayChange, onOverview }: WeatherChartsProps) {
  const timeline = useMemo(() => buildChartTimeline(forecast, selection, dates), [forecast, selection, dates]);
  const days = useMemo(() => chartDays(timeline.times), [timeline.times]);
  const palette = usePalette();
  const now = useMemo(() => locationNow(forecast), [forecast]);
  const today = now?.slice(0, 10);
  const nowIndex = now ? timeline.times.indexOf(`${now.slice(0, 13)}:00`) : -1;
  const [cursorTime, setCursorTime] = useState<string | null>(null);
  const day = days.find((item) => item.date === selectedDate) ?? days.find((item) => item.date === today) ?? days[0];

  if (!day || !timeline.groups.length) {
    return (
      <section className="charts-section">
        <h2>Hourly charts</h2>
        <p className="muted">No hourly chart variables are selected.</p>
      </section>
    );
  }

  const showAll = overview && days.length > 1;
  const first = showAll ? 0 : day.first;
  const last = showAll ? timeline.times.length - 1 : day.last;
  const range: [number, number] = [timeline.stamps[first], timeline.stamps[last] + HOUR];
  const defaultIndex = nowIndex >= day.first && nowIndex <= day.last ? nowIndex : day.first;
  const cursorIndex = cursorTime ? timeline.times.indexOf(cursorTime) : -1;
  const index = cursorIndex >= first && cursorIndex <= last ? cursorIndex : defaultIndex;
  const stamp = timeline.stamps[index];
  const hour = timeline.times[index].slice(11);
  const timeText = `${dayLabel(stamp)}, ${hour}`;
  const active = days.findIndex((item) => item.first <= index && index <= item.last);

  function pickDay(next: ChartDay) {
    const sameHour = timeline.times.indexOf(`${next.date}T${hour}`);
    setCursorTime(timeline.times[sameHour >= 0 ? sameHour : next.first]);
    onDayChange(next.date);
  }

  function stepDay(offset: number) {
    const next = days[active + offset];
    if (next) pickDay(next);
  }

  function pickHour(next: number, openDay = false) {
    const time = timeline.times[Math.max(first, Math.min(last, next))];
    setCursorTime(time);
    if (openDay && showAll) onDayChange(time.slice(0, 10));
  }

  function jumpToNow() {
    setCursorTime(timeline.times[nowIndex]);
    if (!showAll && today) onDayChange(today);
  }

  function showOverview() {
    setCursorTime(timeline.times[index]);
    onOverview();
  }

  return (
    <section className="charts-section" aria-labelledby="charts-heading">
      <div className="section-row">
        <h2 id="charts-heading">Hourly charts</h2>
        {showAll ? <span className="chart-period">{days.length}-day overview</span> : null}
      </div>

      <div className="scrubber-wrap">
        {days.length > 1 ? <ChartDateNav days={days} active={active} today={today} onPick={pickDay} onStep={stepDay} /> : null}
        <div className="scrubber" role="group" aria-label="Chart time">
          <output className="scrubber-time" htmlFor="chart-hour">
            {timeText}
            {index === nowIndex ? <span className="now-tag">Now</span> : null}
          </output>
          <input
            id="chart-hour"
            type="range"
            min={first}
            max={last}
            step={1}
            value={index}
            onInput={(event) => pickHour(Number(event.currentTarget.value))}
            aria-label="Hour shown in charts"
            aria-valuetext={timeText}
          />
          <div className="chart-time-actions">
            {nowIndex >= 0 ? (
              <button type="button" className="now-button" onClick={jumpToNow} disabled={index === nowIndex}>Now</button>
            ) : null}
            {days.length > 1 ? (
              <button type="button" className="chart-view-button" onClick={showAll ? () => pickDay(days[active]) : showOverview}>
                {showAll ? "Day view" : `All ${days.length} days`}
              </button>
            ) : null}
          </div>
        </div>
        <Readout timeline={timeline} index={index} />
      </div>

      <div className="charts-grid">
        {timeline.groups.map((group) => (
          <ChartPanel key={group.id} group={group} timeline={timeline} palette={palette} index={index} nowIndex={nowIndex} range={range} onIndex={pickHour} onStep={stepDay} />
        ))}
      </div>
      <p className="chart-key">
        <span className="key-wet" aria-hidden="true" /> Wet hours <span className="key-night" aria-hidden="true" /> Night <span className="key-now" aria-hidden="true" /> Now
      </p>
    </section>
  );
}
