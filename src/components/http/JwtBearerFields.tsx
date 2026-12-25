import type { I18nDict } from "../../i18n";

export interface JwtBearerValue {
  type: "jwt_bearer";
  secret: string;
  algorithm: string;
  payload: string;
  header_prefix: string;
  in_location: "header" | "query";
  query_param: string;
}

interface JwtBearerFieldsProps {
  dict: I18nDict;
  value: JwtBearerValue;
  onChange: (next: JwtBearerValue) => void;
}

export function JwtBearerFields({ dict, value, onChange }: JwtBearerFieldsProps) {
  return (
    <div className="space-y-2">
      <div className="grid grid-cols-3 gap-2">
        <input
          type="password"
          value={value.secret}
          onChange={(e) => onChange({ ...value, secret: e.target.value })}
          placeholder={dict.jwtSecretPlaceholder}
          className="col-span-2 px-3 py-1.5 text-xs font-mono rounded-md border border-slate-700 bg-slate-950 text-slate-100 outline-none focus:border-indigo-500"
        />
        <select
          aria-label="JWT Algorithm"
          value={value.algorithm || "HS256"}
          onChange={(e) => onChange({ ...value, algorithm: e.target.value })}
          className="px-2 py-1.5 text-xs font-mono rounded-md border border-slate-700 bg-slate-950 text-slate-100 outline-none focus:border-indigo-500"
        >
          <option value="HS256">HS256</option>
        </select>
      </div>

      <div className="grid grid-cols-3 gap-2">
        <select
          value={value.in_location}
          onChange={(e) =>
            onChange({ ...value, in_location: e.target.value === "query" ? "query" : "header" })
          }
          className="px-2 py-1.5 text-xs rounded-md border border-slate-700 bg-slate-950 text-slate-100 outline-none focus:border-indigo-500"
        >
          <option value="header">{dict.locationHeader}</option>
          <option value="query">{dict.locationQuery}</option>
        </select>
        {value.in_location === "query" ? (
          <input
            value={value.query_param}
            onChange={(e) => onChange({ ...value, query_param: e.target.value })}
            placeholder="token"
            className="col-span-2 px-2.5 py-1.5 text-xs font-mono rounded-md border border-slate-700 bg-slate-950 text-slate-100 outline-none focus:border-indigo-500"
          />
        ) : (
          <input
            value={value.header_prefix}
            onChange={(e) => onChange({ ...value, header_prefix: e.target.value })}
            placeholder="Bearer"
            className="col-span-2 px-2.5 py-1.5 text-xs font-mono rounded-md border border-slate-700 bg-slate-950 text-slate-100 outline-none focus:border-indigo-500"
          />
        )}
      </div>

      <textarea
        rows={4}
        value={value.payload}
        onChange={(e) => onChange({ ...value, payload: e.target.value })}
        placeholder={'{\n  "sub": "user_123",\n  "role": "admin"\n}'}
        className="w-full p-2.5 text-xs font-mono rounded-md border border-slate-700 bg-slate-950 text-slate-100 outline-none focus:border-indigo-500"
      />
      <div className="text-[11px] text-slate-500">{dict.jwtAutoSignHint}</div>
    </div>
  );
}
