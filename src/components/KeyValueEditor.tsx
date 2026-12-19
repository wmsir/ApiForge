import { FileText, Plus, Table2, Trash2 } from "lucide-react";
import { useState } from "react";
import type { KeyValueItem } from "../types/api";
import { formatBulkKeyValue, parseBulkKeyValue } from "../utils/pathParams";

interface KeyValueEditorProps {
  items: KeyValueItem[];
  onChange: (next: KeyValueItem[]) => void;
  keyPlaceholder: string;
  valuePlaceholder: string;
  addLabel: string;
  removeLabel?: string;
  bulkEditLabel?: string;
  keyValueLabel?: string;
  bulkPlaceholder?: string;
  allowBulkEdit?: boolean;
}

export function KeyValueEditor({
  items,
  onChange,
  keyPlaceholder,
  valuePlaceholder,
  addLabel,
  removeLabel = "Remove row",
  bulkEditLabel = "Bulk Edit",
  keyValueLabel = "Key-Value",
  bulkPlaceholder = "key: value",
  allowBulkEdit = true,
}: KeyValueEditorProps) {
  const [bulkMode, setBulkMode] = useState(false);
  const [bulkText, setBulkText] = useState("");

  const updateRow = (index: number, patch: Partial<KeyValueItem>) => {
    const next = items.map((item, idx) => (idx === index ? { ...item, ...patch } : item));
    onChange(next);
  };

  const removeRow = (index: number) => {
    onChange(items.filter((_, idx) => idx !== index));
  };

  const addRow = () => {
    onChange([...items, { key: "", value: "", enabled: true }]);
  };

  const toggleBulkMode = () => {
    if (!bulkMode) {
      setBulkText(formatBulkKeyValue(items));
      setBulkMode(true);
    } else {
      onChange(parseBulkKeyValue(bulkText));
      setBulkMode(false);
    }
  };

  return (
    <div className="space-y-1.5">
      {allowBulkEdit && (
        <div className="flex justify-end">
          <button
            type="button"
            onClick={toggleBulkMode}
            className="px-2 py-0.5 text-[11px] rounded border border-slate-700 bg-slate-950 text-slate-300 hover:border-indigo-500/60 hover:text-indigo-400 inline-flex items-center gap-1 cursor-pointer"
          >
            {bulkMode ? <Table2 className="w-3 h-3" /> : <FileText className="w-3 h-3" />}
            <span>{bulkMode ? keyValueLabel : bulkEditLabel}</span>
          </button>
        </div>
      )}

      {bulkMode ? (
        <textarea
          value={bulkText}
          onChange={(e) => {
            const val = e.target.value;
            setBulkText(val);
            onChange(parseBulkKeyValue(val));
          }}
          rows={7}
          placeholder={bulkPlaceholder}
          className="w-full p-2.5 text-xs font-mono rounded-md border border-slate-700 bg-slate-950 text-slate-100 outline-none focus:border-indigo-500 resize-y"
        />
      ) : (
        <>
          <div className="space-y-1">
            {items.map((item, idx) => (
              <div key={idx} className="flex items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={item.enabled}
                  onChange={(e) => updateRow(idx, { enabled: e.target.checked })}
                  className="accent-indigo-500 cursor-pointer"
                />
                <input
                  value={item.key}
                  onChange={(e) => updateRow(idx, { key: e.target.value })}
                  placeholder={keyPlaceholder}
                  className="flex-1 min-w-0 px-2.5 py-1.5 text-xs font-mono rounded-md border border-slate-700 bg-slate-950 text-slate-100 outline-none focus:border-indigo-500"
                />
                <input
                  value={item.value}
                  onChange={(e) => updateRow(idx, { value: e.target.value })}
                  placeholder={valuePlaceholder}
                  className="flex-[1.4] min-w-0 px-2.5 py-1.5 text-xs font-mono rounded-md border border-slate-700 bg-slate-950 text-slate-100 outline-none focus:border-indigo-500"
                />
                <button
                  type="button"
                  onClick={() => removeRow(idx)}
                  className="p-1.5 text-slate-500 hover:text-rose-400 cursor-pointer"
                  aria-label={removeLabel}
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            ))}
          </div>
          <button
            type="button"
            onClick={addRow}
            className="px-2.5 py-1 text-xs text-indigo-400 hover:bg-indigo-950 rounded-md border border-dashed border-indigo-500/40 inline-flex items-center gap-1 cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>{addLabel}</span>
          </button>
        </>
      )}
    </div>
  );
}
