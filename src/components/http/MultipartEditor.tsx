import { FolderOpen, Plus, Trash2 } from "lucide-react";
import type { I18nDict } from "../../i18n";
import { pickLocalFile } from "../../services/tauriBridge";
import type { MultipartField } from "../../types/api";

interface MultipartEditorProps {
  dict: I18nDict;
  fields: MultipartField[];
  onChange: (fields: MultipartField[]) => void;
}

export function MultipartEditor({ dict, fields, onChange }: MultipartEditorProps) {
  const updateRow = (idx: number, patch: Partial<MultipartField>) => {
    onChange(fields.map((f, i) => (i === idx ? { ...f, ...patch } : f)));
  };

  const removeRow = (idx: number) => {
    onChange(fields.filter((_, i) => i !== idx));
  };

  const addRow = () => {
    onChange([
      ...fields,
      { key: "", value: "", fieldType: "text", contentType: "", enabled: true },
    ]);
  };

  const handleBrowse = async (idx: number) => {
    const picked = await pickLocalFile();
    if (picked) updateRow(idx, { value: picked, fieldType: "file" });
  };

  return (
    <div className="space-y-1.5">
      <div className="space-y-1.5">
        {fields.map((field, idx) => (
          <div key={idx} className="flex items-center gap-1.5 flex-wrap sm:flex-nowrap">
            <input
              type="checkbox"
              checked={field.enabled}
              onChange={(e) => updateRow(idx, { enabled: e.target.checked })}
              className="accent-indigo-500 cursor-pointer shrink-0"
            />
            <input
              value={field.key}
              onChange={(e) => updateRow(idx, { key: e.target.value })}
              placeholder={dict.keyLabel}
              className="w-32 sm:w-36 min-w-0 px-2.5 py-1.5 text-xs font-mono rounded-md border border-slate-700 bg-slate-950 text-slate-100 outline-none focus:border-indigo-500"
            />
            <select
              value={field.fieldType}
              onChange={(e) =>
                updateRow(idx, {
                  fieldType: e.target.value === "file" ? "file" : "text",
                })
              }
              className="px-2 py-1.5 text-xs rounded-md border border-slate-700 bg-slate-950 text-slate-200 outline-none focus:border-indigo-500 cursor-pointer shrink-0"
            >
              <option value="text">{dict.multipartText}</option>
              <option value="file">{dict.multipartFile}</option>
            </select>
            <div className="flex-1 min-w-32 flex items-center gap-1">
              <input
                value={field.value}
                onChange={(e) => updateRow(idx, { value: e.target.value })}
                placeholder={field.fieldType === "file" ? "/path/to/file" : dict.valueLabel}
                className="flex-1 min-w-0 px-2.5 py-1.5 text-xs font-mono rounded-md border border-slate-700 bg-slate-950 text-slate-100 outline-none focus:border-indigo-500"
              />
              {field.fieldType === "file" && (
                <button
                  type="button"
                  onClick={() => void handleBrowse(idx)}
                  title={dict.selectFile}
                  className="px-2 py-1.5 text-xs rounded-md border border-slate-700 bg-slate-950 text-indigo-400 hover:border-indigo-500/60 inline-flex items-center gap-1 shrink-0 cursor-pointer"
                >
                  <FolderOpen className="w-3.5 h-3.5" />
                  <span className="hidden xl:inline">{dict.selectFile}</span>
                </button>
              )}
            </div>
            <input
              value={field.contentType}
              onChange={(e) => updateRow(idx, { contentType: e.target.value })}
              placeholder="MIME (auto)"
              className="w-28 min-w-0 px-2 py-1.5 text-xs font-mono rounded-md border border-slate-700 bg-slate-950 text-slate-300 outline-none focus:border-indigo-500"
            />
            <button
              type="button"
              onClick={() => removeRow(idx)}
              aria-label={dict.removeRow}
              className="p-1.5 text-slate-500 hover:text-rose-400 cursor-pointer shrink-0"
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
        <span>{dict.addRow}</span>
      </button>
    </div>
  );
}
