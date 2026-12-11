import { useState, useCallback, useEffect } from "react";
import { invokeFn, ACTIONS } from "./api";
import type { Control, Evidence, AmendmentImpact, ContractSummary, ControlRoomResult } from "./types";
import { isFailure } from "./types";
import { ControlRoom } from "./components/ControlRoom";
import { ContractDetail } from "./components/ContractDetail";
import { ControlDetail } from "./components/ControlDetail";
import { AmendmentImpactView } from "./components/AmendmentImpactView";
import { ContractWorkflow } from "./components/ContractWorkflow";

type View = "control-room" | "contract-detail" | "control-detail" | "amendment-impact";

export default function App() {
  const [view, setView] = useState<View>("control-room");
  const [contracts, setContracts] = useState<ContractSummary[]>([]);
  const [controls, setControls] = useState<Control[]>([]);
  const [evidence, setEvidence] = useState<Evidence[]>([]);
  const [impacts, setImpacts] = useState<AmendmentImpact[]>([]);
  const [selected, setSelected] = useState<Control | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  /**
   * Load the Control Room from the shared action layer.
   *
   * There is deliberately NO demo-data fallback. If the backend cannot be
   * reached, the UI says so and shows an empty state. Showing invented
   * contracts and evidence would make a broken installation look like a
   * working one, which is the opposite of what this app is for.
   */
  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const result = await invokeFn(ACTIONS.GET_CONTROL_STATUS, {});
      if (isFailure(result)) {
        setError(`${result.code}: ${result.error}`);
        setContracts([]);
        setControls([]);
        setEvidence([]);
        setImpacts([]);
        return;
      }
      const room = result as ControlRoomResult;
      setContracts(room.contracts ?? []);
      setControls(room.controls ?? []);
      setEvidence(room.evidence ?? []);
      setImpacts(room.amendmentImpacts ?? []);
    } catch (e: any) {
      setError(e?.message ?? "Unable to load Cordane data");
      setContracts([]);
      setControls([]);
      setEvidence([]);
      setImpacts([]);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const openControl = useCallback((c: Control) => {
    setSelected(c);
    setView("control-detail");
  }, []);

  return (
    <div className="app">
      <header className="app-header">
        <div className="brand">
          <span className="brand-mark">◉</span>
          <span className="brand-name">Cordane</span>
          <span className="brand-sub">Contract Control</span>
        </div>
        <button className="btn" onClick={load} disabled={loading}>
          {loading ? "Refreshing…" : "Refresh"}
        </button>
      </header>

      {error && (
        <div className="app-error">
          <strong>Cordane could not load its records.</strong>
          <div style={{ marginTop: 4 }}>{error}</div>
          <div style={{ marginTop: 4, fontSize: 12, opacity: 0.8 }}>
            No data is displayed because none could be read. Cordane never shows
            placeholder records in place of real ones.
          </div>
        </div>
      )}

      <nav className="app-nav">
        <button className={view === "control-room" ? "active" : ""} onClick={() => setView("control-room")}>
          Control Room
        </button>
        <button className={view === "contract-detail" ? "active" : ""} onClick={() => setView("contract-detail")}>
          Contracts
        </button>
        <button
          className={view === "amendment-impact" ? "active" : ""}
          onClick={() => setView("amendment-impact")}
        >
          Amendment Impact
        </button>
      </nav>

      <main className="app-main">
        {view === "control-room" && (
          <ControlRoom
            controls={controls}
            impacts={impacts}
            evidence={evidence}
            onSelectControl={openControl}
            onViewImpacts={() => setView("amendment-impact")}
          />
        )}
        {view === "contract-detail" && (
          <>
            <ContractWorkflow onChanged={load} />
            <ContractDetail contracts={contracts} controls={controls} />
          </>
        )}
        {view === "control-detail" && selected && (
          <ControlDetail control={selected} evidence={evidence} />
        )}
        {view === "amendment-impact" && (
          <AmendmentImpactView impacts={impacts} controls={controls} />
        )}
      </main>
    </div>
  );
}
