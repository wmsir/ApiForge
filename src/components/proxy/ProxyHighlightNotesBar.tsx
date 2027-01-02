import { BookmarkPlus, Check, Palette, Plus, StickyNote, Trash2, X } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import type { I18nDict } from "../../i18n";
import type { ProxyFilterPreset, ProxyHighlightColor, ProxyHighlightRule } from "../../types/v100";
import { DEFAULT_PROXY_PRESETS } from "../../utils/proxyHighlightPresets";

export interface ProxyHighlightNotesBarProps {
  dict: I18nDict;
  rules: ProxyHighlightRule[];
  onRulesChange: (next: ProxyHighlightRule[]) => void;
  presets: ProxyFilterPreset[];
  activePresetId: string | null;
  onApplyPreset: (preset: ProxyFilterPreset) => void;
  onSaveCurrentAsPreset: (name: string) => void;
  onDeletePreset: (id: string) => void;
  selectedEntryId?: string | null;
  selectedEntryNote?: string;
  onSaveEntryNote?: (entryId: string, note: string) => void;
}

const COLORS: readonly ProxyHighlightColor[] = ["rose", "amber", "emerald", "sky", "violet", "indigo"] as const;
const RULE_METHODS = ["", "GET", "POST", "PUT", "PATCH", "DELETE", "CONNECT"] as const;
const INP = "px-2 py-1 text-xs rounded-md border border-slate-700 bg-slate-950 text-slate-100 outline-none focus:border-indigo-500 focus-visible:outline-2 focus-visible:outline-indigo-400 focus-visible:outline-offset-1";
const tr = (dict: I18nDict, key: string, fb: string): string => (dict as Record<string, string>)[key] || fb;

const SWATCH: Record<ProxyHighlightColor, { dot: string; border: string; ring: string; label: string }> = {
  rose: { dot: "bg-rose-500", border: "border-l-rose-500", ring: "ring-rose-300", label: "Rose" },
  amber: { dot: "bg-amber-400", border: "border-l-amber-400", ring: "ring-amber-200", label: "Amber" },
  emerald: { dot: "bg-emerald-500", border: "border-l-emerald-500", ring: "ring-emerald-300", label: "Emerald" },
  sky: { dot: "bg-sky-400", border: "border-l-sky-400", ring: "ring-sky-200", label: "Sky" },
  violet: { dot: "bg-violet-500", border: "border-l-violet-500", ring: "ring-violet-300", label: "Violet" },
  indigo: { dot: "bg-indigo-500", border: "border-l-indigo-500", ring: "ring-indigo-300", label: "Indigo" },
};

function applyOptInt(raw: string, max: number, cb: (val: number | null) => void): void {
  const t = raw.trim();
  if (!t) { cb(null); return; }
  if (/^\d+$/.test(t)) cb(Math.min(max, Number(t)));
}

export function ProxyHighlightNotesBar({
  dict, rules, onRulesChange, presets, activePresetId, onApplyPreset,
  onSaveCurrentAsPreset, onDeletePreset, selectedEntryId, selectedEntryNote, onSaveEntryNote,
}: ProxyHighlightNotesBarProps) {
  const uid = useId();
  const [rulesOpen, setRulesOpen] = useState(false);
  const [addingPreset, setAddingPreset] = useState(false);
  const [presetName, setPresetName] = useState("");
  const [noteOpen, setNoteOpen] = useState(false);
  const [noteDraft, setNoteDraft] = useState(selectedEntryNote ?? "");
  const [noteSaved, setNoteSaved] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => { setNoteDraft(selectedEntryNote ?? ""); setNoteSaved(false); }, [selectedEntryId, selectedEntryNote]);
  useEffect(() => () => { if (timerRef.current) clearTimeout(timerRef.current); }, []);

  const effectivePresets = presets.length > 0 ? presets : DEFAULT_PROXY_PRESETS;
  const enabledRules = rules.filter((r) => r.enabled).length;
  const hasNote = Boolean(selectedEntryNote && selectedEntryNote.trim().length > 0);

  const commitPreset = () => {
    const t = presetName.trim();
    if (!t) return;
    onSaveCurrentAsPreset(t);
    setPresetName("");
    setAddingPreset(false);
  };

  const commitNote = () => {
    if (!selectedEntryId || !onSaveEntryNote) return;
    onSaveEntryNote(selectedEntryId, noteDraft.trim());
    setNoteSaved(true);
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => setNoteSaved(false), 1400);
  };

  const clearNote = () => {
    if (!selectedEntryId || !onSaveEntryNote) return;
    setNoteDraft("");
    onSaveEntryNote(selectedEntryId, "");
    setNoteSaved(false);
  };

  const addRule = () => {
    const color = COLORS[rules.length % COLORS.length] ?? "rose";
    onRulesChange([{
      id: `hl-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      name: `${tr(dict, "proxyHlRuleLabel", "Rule")} #${rules.length + 1}`,
      enabled: true, color, urlContains: "", method: "",
      statusMin: null, statusMax: null, minDurationMs: null,
    }, ...rules]);
  };
  const updateRule = (id: string, patch: Partial<ProxyHighlightRule>) => onRulesChange(rules.map((r) => (r.id === id ? { ...r, ...patch } : r)));
  const deleteRule = (id: string) => onRulesChange(rules.filter((r) => r.id !== id));

  return (
    <div className="px-2.5 py-1.5 border-b border-slate-800 bg-slate-900/60 space-y-1.5 text-xs">
      <div role="toolbar" aria-label={tr(dict, "proxyPresetToolbarLabel", "Filter presets, color rules, and request notes")} className="flex items-center gap-1.5 flex-wrap">
        <div role="group" aria-label={tr(dict, "proxyPresetGroupLabel", "Filter presets")} className="flex items-center gap-1 flex-wrap">
          {effectivePresets.map((preset) => {
            const active = activePresetId === preset.id;
            return (
              <div key={preset.id} className={`inline-flex items-center rounded-md border text-[11px] ${active ? "border-indigo-500/60 bg-indigo-950/70 text-indigo-200 font-medium" : "border-slate-700 bg-slate-950 text-slate-300 hover:border-indigo-500/50"}`}>
                <button type="button" aria-pressed={active} onClick={() => onApplyPreset(preset)} className="px-2 py-0.5 cursor-pointer rounded-md focus-visible:outline-2 focus-visible:outline-indigo-400">
                  {preset.name}
                </button>
                {!preset.builtIn && (
                  <button type="button" onClick={() => onDeletePreset(preset.id)} aria-label={`${tr(dict, "proxyPresetDelete", "Delete preset")} ${preset.name}`} title={tr(dict, "proxyPresetDelete", "Delete preset")} className="pe-1.5 ps-0.5 py-0.5 text-slate-500 hover:text-rose-400 cursor-pointer">
                    <X className="w-3 h-3" aria-hidden="true" />
                  </button>
                )}
              </div>
            );
          })}

          {addingPreset ? (
            <div className="inline-flex items-center gap-1 bg-slate-950 border border-indigo-500/50 rounded-md px-1.5 py-0.5">
              <input
                value={presetName} onChange={(e) => setPresetName(e.target.value)} autoFocus
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.nativeEvent.isComposing) { e.preventDefault(); commitPreset(); }
                  else if (e.key === "Escape") { setAddingPreset(false); setPresetName(""); }
                }}
                placeholder={tr(dict, "proxyPresetNamePh", "Preset name...")} aria-label={tr(dict, "proxyPresetNamePh", "Preset name")}
                className="w-28 bg-transparent text-[11px] text-slate-100 outline-none"
              />
              <button type="button" disabled={!presetName.trim()} onClick={commitPreset} aria-label={tr(dict, "proxyPresetConfirm", "Save preset")} className="text-emerald-400 hover:text-emerald-300 disabled:opacity-40 cursor-pointer"><Check className="w-3 h-3" aria-hidden="true" /></button>
              <button type="button" onClick={() => { setAddingPreset(false); setPresetName(""); }} aria-label={tr(dict, "close", "Cancel")} className="text-slate-400 hover:text-slate-200 cursor-pointer"><X className="w-3 h-3" aria-hidden="true" /></button>
            </div>
          ) : (
            <button type="button" onClick={() => setAddingPreset(true)} className="px-2 py-0.5 rounded-md border border-dashed border-slate-700 bg-slate-950 text-[11px] text-slate-300 hover:border-indigo-500/60 hover:text-indigo-200 inline-flex items-center gap-1 cursor-pointer">
              <BookmarkPlus className="w-3 h-3 text-indigo-400" aria-hidden="true" /><span>+ {tr(dict, "proxyPresetSaveBtn", "Save Preset")}</span>
            </button>
          )}
        </div>

        <div role="group" aria-label={tr(dict, "proxyHlToolsGroup", "Highlight rules and notes")} className="ms-auto flex items-center gap-1.5 flex-wrap">
          <button
            type="button" aria-expanded={rulesOpen} aria-pressed={rulesOpen} aria-controls={`${uid}-hl-panel`}
            onClick={() => setRulesOpen((v) => !v)}
            className={`px-2 py-0.5 rounded-md border text-[11px] inline-flex items-center gap-1 cursor-pointer ${rulesOpen || enabledRules > 0 ? "border-indigo-500/60 bg-indigo-950/70 text-indigo-200" : "border-slate-700 bg-slate-950 text-slate-300 hover:border-indigo-500/50"}`}
          >
            <Palette className="w-3 h-3 text-indigo-400" aria-hidden="true" /><span>{tr(dict, "proxyHlColorRules", "Color Rules")} ({rules.length})</span>
          </button>

          {selectedEntryId && (
            <button
              type="button" aria-expanded={noteOpen} aria-pressed={noteOpen} aria-controls={`${uid}-note-panel`}
              onClick={() => setNoteOpen((v) => !v)} title={hasNote ? selectedEntryNote : tr(dict, "proxyNoteAddHint", "Attach troubleshooting note")}
              className={`px-2 py-0.5 rounded-md border text-[11px] inline-flex items-center gap-1 cursor-pointer ${noteOpen || hasNote ? "border-amber-500/50 bg-amber-950/60 text-amber-200" : "border-slate-700 bg-slate-950 text-slate-300 hover:border-amber-500/50"}`}
            >
              <StickyNote className={`w-3 h-3 ${hasNote ? "text-amber-400" : "text-slate-400"}`} aria-hidden="true" />
              <span>{tr(dict, "proxyNoteBtn", "Note")}</span>
              {hasNote && <span className="w-1.5 h-1.5 rounded-full bg-amber-400" aria-hidden="true" />}
            </button>
          )}
        </div>
      </div>

      {selectedEntryId && noteOpen && (
        <div id={`${uid}-note-panel`} className="px-2 py-1.5 rounded-lg border border-amber-500/30 bg-slate-950/90 flex items-center gap-1.5 flex-wrap">
          <label htmlFor={`${uid}-note-in`} className="inline-flex items-center gap-1 text-[11px] font-medium text-amber-300 shrink-0">
            <StickyNote className="w-3 h-3" aria-hidden="true" /><span>{tr(dict, "proxyNoteLabel", "Note")}</span>
          </label>
          <input
            id={`${uid}-note-in`} value={noteDraft} onChange={(e) => { setNoteDraft(e.target.value); setNoteSaved(false); }}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.nativeEvent.isComposing) { e.preventDefault(); commitNote(); }
              else if (e.key === "Escape") setNoteOpen(false);
            }}
            placeholder={tr(dict, "proxyNotePlaceholder", "Attach troubleshooting note to selected request...")} className={`${INP} flex-1 min-w-40`}
          />
          <button type="button" disabled={!onSaveEntryNote} onClick={commitNote} className="px-2.5 py-1 rounded-md bg-indigo-500 hover:bg-indigo-600 disabled:opacity-40 text-white font-semibold inline-flex items-center gap-1 cursor-pointer">
            <Check className="w-3 h-3" aria-hidden="true" /><span>{noteSaved ? tr(dict, "proxyNoteSaved", "Saved") : tr(dict, "save", "Save")}</span>
          </button>
          {(hasNote || noteDraft.trim()) && (
            <button type="button" onClick={clearNote} aria-label={tr(dict, "proxyNoteClear", "Clear note")} title={tr(dict, "proxyNoteClear", "Clear note")} className="p-1 text-slate-400 hover:text-rose-400 cursor-pointer"><Trash2 className="w-3.5 h-3.5" aria-hidden="true" /></button>
          )}
          <button type="button" onClick={() => setNoteOpen(false)} aria-label={tr(dict, "close", "Close")} className="p-1 text-slate-400 hover:text-slate-200 cursor-pointer"><X className="w-3.5 h-3.5" aria-hidden="true" /></button>
        </div>
      )}

      {rulesOpen && (
        <div id={`${uid}-hl-panel`} className="p-2.5 rounded-lg border border-slate-800 bg-slate-950/95 space-y-2">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-1.5 font-semibold text-slate-200">
              <Palette className="w-3.5 h-3.5 text-indigo-400" aria-hidden="true" /><span>{tr(dict, "proxyHlPanelTitle", "Traffic Color Highlight Rules")}</span>
              <span className="px-1.5 py-0.5 rounded-full bg-slate-900 border border-slate-800 font-mono text-[10px] text-indigo-300">{enabledRules}/{rules.length}</span>
            </div>
            <div className="flex items-center gap-1.5">
              <button type="button" onClick={addRule} className="px-2 py-1 rounded-md border border-slate-700 bg-slate-900 text-slate-200 hover:border-indigo-500/60 inline-flex items-center gap-1 cursor-pointer">
                <Plus className="w-3 h-3 text-indigo-400" aria-hidden="true" /><span>{tr(dict, "proxyHlAddRule", "Add Rule")}</span>
              </button>
              <button type="button" onClick={() => setRulesOpen(false)} aria-label={tr(dict, "close", "Close")} className="p-1 text-slate-400 hover:text-slate-200 cursor-pointer"><X className="w-3.5 h-3.5" aria-hidden="true" /></button>
            </div>
          </div>

          {rules.length === 0 ? (
            <div className="py-4 text-center text-[11px] text-slate-500 border border-dashed border-slate-800 rounded-md">{tr(dict, "proxyHlEmpty", "No highlight rules yet. Add a rule to color-code matching traffic rows.")}</div>
          ) : (
            <div className="space-y-1.5 max-h-56 overflow-y-auto pr-0.5">
              {rules.map((r) => {
                const sw = SWATCH[r.color] ?? SWATCH.indigo;
                return (
                  <div key={r.id} className={`p-2 rounded-md border border-slate-800 border-l-2 ${sw.border} bg-slate-900/70 space-y-1.5`}>
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <input type="checkbox" checked={r.enabled} onChange={(e) => updateRule(r.id, { enabled: e.target.checked })} aria-label={tr(dict, "enabled", "Enabled")} className="accent-indigo-500 cursor-pointer" />
                      <div role="group" aria-label={tr(dict, "proxyHlColorPick", "Highlight color")} className="inline-flex items-center gap-1 px-1 py-0.5 rounded bg-slate-950 border border-slate-800">
                        {COLORS.map((c) => {
                          const m = SWATCH[c];
                          const sel = r.color === c;
                          return (
                            <button
                              key={c} type="button" aria-pressed={sel} aria-label={m.label} title={m.label}
                              onClick={() => updateRule(r.id, { color: c })}
                              className={`w-3.5 h-3.5 rounded-full ${m.dot} cursor-pointer ${sel ? `ring-2 ring-offset-1 ring-offset-slate-950 ${m.ring}` : "opacity-55 hover:opacity-100"}`}
                            />
                          );
                        })}
                      </div>
                      <input value={r.name} onChange={(e) => updateRule(r.id, { name: e.target.value })} placeholder={tr(dict, "proxyHlNamePh", "Rule name")} aria-label={tr(dict, "proxyHlNamePh", "Rule name")} className={`${INP} flex-1 min-w-28 font-medium`} />
                      <button type="button" onClick={() => deleteRule(r.id)} aria-label={tr(dict, "delete", "Delete")} className="p-1 text-slate-500 hover:text-rose-400 cursor-pointer"><Trash2 className="w-3.5 h-3.5" aria-hidden="true" /></button>
                    </div>
                    <div className="flex items-center gap-1.5 flex-wrap ps-5">
                      <select value={r.method ?? ""} onChange={(e) => updateRule(r.id, { method: e.target.value })} aria-label={tr(dict, "proxyHlMethod", "Method filter")} className={`${INP} w-20 font-mono`}>
                        {RULE_METHODS.map((m) => <option key={m || "ALL"} value={m} className="bg-slate-900">{m || "ALL"}</option>)}
                      </select>
                      <input value={r.urlContains ?? ""} onChange={(e) => updateRule(r.id, { urlContains: e.target.value })} placeholder={tr(dict, "proxyHlUrlPh", "URL contains...")} aria-label={tr(dict, "proxyHlUrlPh", "URL contains")} autoCorrect="off" autoCapitalize="none" spellCheck={false} className={`${INP} flex-1 min-w-32 font-mono`} />
                      <input type="text" inputMode="numeric" value={r.statusMin ?? ""} onChange={(e) => applyOptInt(e.target.value, 599, (v) => updateRule(r.id, { statusMin: v }))} placeholder={tr(dict, "proxyHlStatusMinPh", "Min")} aria-label={tr(dict, "proxyHlStatusMin", "Min status code")} className={`${INP} w-14 font-mono`} />
                      <span className="text-slate-500">–</span>
                      <input type="text" inputMode="numeric" value={r.statusMax ?? ""} onChange={(e) => applyOptInt(e.target.value, 599, (v) => updateRule(r.id, { statusMax: v }))} placeholder={tr(dict, "proxyHlStatusMaxPh", "Max")} aria-label={tr(dict, "proxyHlStatusMax", "Max status code")} className={`${INP} w-14 font-mono`} />
                      <input type="text" inputMode="numeric" value={r.minDurationMs ?? ""} onChange={(e) => applyOptInt(e.target.value, 600000, (v) => updateRule(r.id, { minDurationMs: v }))} placeholder={tr(dict, "proxyHlMinMsPh", ">ms")} aria-label={tr(dict, "proxyHlMinMs", "Min duration ms")} className={`${INP} w-16 font-mono`} />
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
