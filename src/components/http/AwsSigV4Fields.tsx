import type { I18nDict } from "../../i18n";

export interface AwsSigV4Value {
  type: "aws_sigv4";
  access_key: string;
  secret_key: string;
  region: string;
  service: string;
  session_token: string;
}

interface AwsSigV4FieldsProps {
  dict: I18nDict;
  value: AwsSigV4Value;
  onChange: (next: AwsSigV4Value) => void;
}

export function AwsSigV4Fields({ dict, value, onChange }: AwsSigV4FieldsProps) {
  return (
    <div className="space-y-2">
      <div className="grid grid-cols-2 gap-2">
        <input
          value={value.access_key}
          onChange={(e) => onChange({ ...value, access_key: e.target.value })}
          placeholder={dict.awsAccessKey}
          className="px-3 py-1.5 text-xs font-mono rounded-md border border-slate-700 bg-slate-950 text-slate-100 outline-none focus:border-indigo-500"
        />
        <input
          type="password"
          value={value.secret_key}
          onChange={(e) => onChange({ ...value, secret_key: e.target.value })}
          placeholder={dict.awsSecretKey}
          className="px-3 py-1.5 text-xs font-mono rounded-md border border-slate-700 bg-slate-950 text-slate-100 outline-none focus:border-indigo-500"
        />
      </div>
      <div className="grid grid-cols-3 gap-2">
        <input
          value={value.region}
          onChange={(e) => onChange({ ...value, region: e.target.value })}
          placeholder={dict.awsRegion}
          className="px-2.5 py-1.5 text-xs font-mono rounded-md border border-slate-700 bg-slate-950 text-slate-100 outline-none focus:border-indigo-500"
        />
        <input
          value={value.service}
          onChange={(e) => onChange({ ...value, service: e.target.value })}
          placeholder={dict.awsService}
          className="px-2.5 py-1.5 text-xs font-mono rounded-md border border-slate-700 bg-slate-950 text-slate-100 outline-none focus:border-indigo-500"
        />
        <input
          type="password"
          value={value.session_token}
          onChange={(e) => onChange({ ...value, session_token: e.target.value })}
          placeholder={dict.awsSessionToken}
          className="px-2.5 py-1.5 text-xs font-mono rounded-md border border-slate-700 bg-slate-950 text-slate-100 outline-none focus:border-indigo-500"
        />
      </div>
    </div>
  );
}
