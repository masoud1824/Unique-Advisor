import { useEffect, useRef, useState } from "react";
import { loadTodaysBirthdays, setDailyBirthdayDesk } from "@/lib/birthday-desk.functions";

function msUntilZoneMidnight(timeZone: string) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date());
  const num = (type: string) => Number(parts.find((part) => part.type === type)?.value || 0);
  const left = ((23 - num("hour")) * 3600 + (59 - num("minute")) * 60 + (60 - num("second"))) * 1000;
  return Math.min(Math.max(left, 1000), 24 * 60 * 60 * 1000);
}
type Row = { contactId: string; name: string; card: "accepted" | "delivered" | "failed" | "uncertain" | "not sent" | "unavailable" };

export function DailyBirthdaySwitch({ on, disabled, onClick }: { on: boolean; disabled?: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      aria-pressed={on}
      disabled={disabled}
      onClick={onClick}
      className="mt-3"
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: 10,
        borderRadius: 8,
        padding: "10px 14px",
        fontWeight: 600,
        cursor: disabled ? "wait" : "pointer",
        background: on ? "#1C3D36" : "#f3efe6",
        color: on ? "#ffffff" : "#1a1916",
        border: on ? "1.5px solid #1C3D36" : "1.5px solid #6B655C",
      }}
    >
      Daily birthday cards
      <span
        style={{
          borderRadius: 999,
          padding: "2px 10px",
          fontSize: "0.78rem",
          letterSpacing: "0.04em",
          textTransform: "uppercase",
          background: on ? "#d8f3e4" : "#f3d6d0",
          color: on ? "#145c38" : "#8a2b22",
        }}
      >
        {on ? "On" : "Off"}
      </span>
    </button>
  );
}
type Report = { date: string; timeZone: string; records: "read" | "unavailable"; daily: "on" | "off"; mailBlocked: boolean; people: Row[] };

export function TodayBirthdays({ slug, code }: { slug: string; code: string; onSettings?: () => void }) {
  const [report, setReport] = useState<Report | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const request = useRef(0);

  useEffect(() => {
    let gone = false;
    let midnight = 0;
    const load = () => {
      const ticket = request.current;
      void loadTodaysBirthdays({ data: { slug, code } }).then((result) => {
        if (gone || ticket !== request.current) return;
        if (!result?.ok) {
          setError("error" in result && result.error ? result.error : "Today's birthdays could not be read.");
          return;
        }
        setError("");
        setReport({
          date: result.date,
          timeZone: result.timeZone,
          records: result.records,
          daily: result.daily,
          mailBlocked: result.mailBlocked,
          people: result.people,
        });
        window.clearTimeout(midnight);
        midnight = window.setTimeout(load, msUntilZoneMidnight(result.timeZone));
      }).catch(() => {
        if (!gone) setError("Today's birthdays could not be read.");
      });
    };
    load();
    const timer = window.setInterval(load, 15 * 60 * 1000);
    const onFocus = () => load();
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onFocus);
    return () => {
      gone = true;
      window.clearInterval(timer);
      window.clearTimeout(midnight);
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onFocus);
    };
  }, [slug, code]);

  async function toggle() {
    if (!report || busy) return;
    const next = report.daily === "on" ? "off" : "on";
    const ticket = ++request.current;
    setReport({ ...report, daily: next });
    setError("");
    setBusy(true);
    try {
      const result = await setDailyBirthdayDesk({ data: { slug, code, enabled: next === "on" } });
      if (ticket !== request.current) return;
      if (!result.ok) {
        setReport(report);
        setError(result.error || "Daily birthday cards were not changed.");
        return;
      }
      setReport({ ...report, daily: result.storedEnabled ? "on" : "off" });
    } catch {
      if (ticket !== request.current) return;
      setReport(report);
      setError("Daily birthday cards were not changed.");
    } finally {
      setBusy(false);
    }
  }

  const on = report?.daily === "on";
  const status = !report
    ? ""
    : on
      ? report.mailBlocked
        ? "Daily birthday cards are on. At 9:00 this desk looks. Mail is not sent from this copy, and a card is not marked sent twice."
        : "Daily birthday cards are on. At 9:00 the saved card is sent once. It is not sent again that year."
      : "Daily birthday cards are off. Nothing is sent until you turn them on.";

  return (
    <section className="ua-panel mb-6 p-6" data-todays-birthdays>
      <h2 className="text-lg font-semibold">Today's birthdays</h2>
      <p className="mt-1 text-sm" style={{ color: "#5a6a7a" }}>
        {report ? `${report.date} in ${report.timeZone}. ` : ""}
        {status}
      </p>
      <DailyBirthdaySwitch on={on} disabled={!report || busy} onClick={() => void toggle()} />
      {error && <p className="mt-3 text-sm font-semibold" style={{ color: "#b42318" }}>{error}</p>}
      {report?.records === "unavailable" && <p className="mt-3 text-sm font-semibold">Birthday card records could not be read, so sent or not sent is unavailable.</p>}
      {report && report.people.length === 0 && <p className="mt-3 text-sm">No birthdays today.</p>}
      {report && report.people.length > 0 && (
        <ul className="mt-3">
          {report.people.map((person) => (
            <li key={person.contactId} className="border-b py-2 text-sm" style={{ borderColor: "#e1e8ef" }}>
              <strong>{person.name}</strong>
              <span className="block" style={{ color: "#5a6a7a" }}>Birthday card: {person.card}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
