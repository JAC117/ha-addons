import React, { useRef, useState } from 'react';
import {
  AlertTriangle,
  CalendarDays,
  CalendarPlus,
  CheckCircle2,
  Download,
  FileSpreadsheet,
  Shield,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type { AppState, UserProfile } from '../types';
import { exportLogsAsIcs, exportScheduleAsIcs } from '../utils/calendar';
import {
  exportLogsAsCsv,
  exportStateAsJson,
  exportVialHistoryAsCsv,
  parseImportedJson,
  type ImportedData,
  type StorageMode,
} from '../utils/storage';

interface SettingsModalProps {
  isOpen: boolean;
  onClose: () => void;
  state: AppState;
  activeUser: UserProfile;
  storageMode: StorageMode;
  onImportData: (data: ImportedData) => void;
  onClearActiveUserData: () => void;
}

export const SettingsModal: React.FC<SettingsModalProps> = ({
  isOpen,
  onClose,
  state,
  activeUser,
  storageMode,
  onImportData,
  onClearActiveUserData,
}) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);

  if (!isOpen) return null;

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const text = typeof reader.result === 'string' ? reader.result : '';
      const parsed = parseImportedJson(text);
      if (parsed.ok) {
        onImportData(parsed.data);
        if (parsed.data.kind === 'multi') {
          setFeedback({
            type: 'success',
            text: `Imported ${parsed.data.users.length} user ${parsed.data.users.length === 1 ? 'profile' : 'profiles'}.`,
          });
        } else {
          setFeedback({
            type: 'success',
            text: `Imported ${parsed.data.protocols.length} protocols and ${parsed.data.logs.length} logs into ${activeUser.name}.`,
          });
        }
      } else {
        setFeedback({ type: 'error', text: parsed.error });
      }
      if (fileInputRef.current) fileInputRef.current.value = '';
    };
    reader.readAsText(file);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/60 backdrop-blur-xs">
      <div className="w-full max-w-lg max-h-[90vh] overflow-y-auto bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl shadow-xl">
        <div className="sticky top-0 z-10 flex items-center justify-between px-6 py-4 bg-white dark:bg-slate-900 border-b border-slate-100 dark:border-slate-800">
          <div className="flex items-center gap-2">
            <Shield className="w-5 h-5 text-teal-600 dark:text-teal-400" />
            <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100">
              Privacy &amp; Data Management
            </h2>
          </div>
          <button
            type="button"
            onClick={() => {
              setConfirmClear(false);
              setFeedback(null);
              onClose();
            }}
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-6 space-y-5">
          {/* Privacy Callout */}
          <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700/80 text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
            {storageMode === 'ha-server' ? (
              <>
                <strong className="text-slate-900 dark:text-slate-100">
                  Home Assistant Local Storage:
                </strong>{' '}
                User profiles, protocols, vial inventory, and injection logs are persisted locally on your Home Assistant instance (<code className="font-mono text-teal-700 dark:text-teal-300">/data/peptilog-state.json</code>, included in Home Assistant backups) and cached in <code className="font-mono text-teal-700 dark:text-teal-300">localStorage</code>. Nothing is sent to external cloud servers.
              </>
            ) : (
              <>
                <strong className="text-slate-900 dark:text-slate-100">
                  100% Browser Local Storage:
                </strong>{' '}
                All user profiles, protocols, vial inventory, and injection logs are stored exclusively in your browser&apos;s <code className="font-mono text-teal-700 dark:text-teal-300">localStorage</code>. Nothing is transmitted to external servers.
              </>
            )}
          </div>

          {feedback && (
            <div
              className={`flex items-center gap-2 p-3 rounded-xl text-xs font-medium border ${
                feedback.type === 'success'
                  ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300'
                  : 'bg-rose-50 dark:bg-rose-950/40 border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300'
              }`}
            >
              {feedback.type === 'success' ? (
                <CheckCircle2 className="w-4 h-4 shrink-0" />
              ) : (
                <AlertTriangle className="w-4 h-4 shrink-0" />
              )}
              <span>{feedback.text}</span>
            </div>
          )}

          {/* Export / Import Actions */}
          <div className="space-y-2.5">
            <button
              id="btn-export-json"
              type="button"
              onClick={() => {
                exportStateAsJson(state);
                setFeedback({ type: 'success', text: 'Full JSON backup downloaded (all profiles).' });
              }}
              className="w-full flex items-center justify-between px-4 py-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800/50 hover:border-teal-500 transition-colors cursor-pointer"
            >
              <div className="flex items-center gap-3 text-left">
                <Download className="w-4 h-4 text-teal-600 dark:text-teal-400" />
                <div>
                  <div className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                    Export Data (JSON)
                  </div>
                  <div className="text-xs text-slate-500 dark:text-slate-400">
                    Full backup of all {state.users.length} user {state.users.length === 1 ? 'profile' : 'profiles'}
                  </div>
                </div>
              </div>
              <span className="font-mono text-xs text-slate-400">.json</span>
            </button>

            <button
              id="btn-import-json"
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="w-full flex items-center justify-between px-4 py-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800/50 hover:border-teal-500 transition-colors cursor-pointer"
            >
              <div className="flex items-center gap-3 text-left">
                <Upload className="w-4 h-4 text-sky-600 dark:text-sky-400" />
                <div>
                  <div className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                    Import Data (JSON)
                  </div>
                  <div className="text-xs text-slate-500 dark:text-slate-400">
                    Restore from a previously exported PepiLog backup
                  </div>
                </div>
              </div>
              <span className="font-mono text-xs text-slate-400">.json</span>
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept="application/json,.json"
              onChange={handleFileChange}
              className="hidden"
            />

            <button
              id="btn-export-csv"
              type="button"
              onClick={() => {
                exportLogsAsCsv(activeUser.logs, activeUser.name);
                setFeedback({ type: 'success', text: `Exported ${activeUser.name}'s injection logs as CSV.` });
              }}
              className="w-full flex items-center justify-between px-4 py-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800/50 hover:border-teal-500 transition-colors cursor-pointer"
            >
              <div className="flex items-center gap-3 text-left">
                <FileSpreadsheet className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                <div>
                  <div className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                    Export Logs (CSV) · {activeUser.name}
                  </div>
                  <div className="text-xs text-slate-500 dark:text-slate-400">
                    Spreadsheet-ready history ({activeUser.logs.length} records)
                  </div>
                </div>
              </div>
              <span className="font-mono text-xs text-slate-400">.csv</span>
            </button>

            <button
              id="btn-export-vials-csv"
              type="button"
              onClick={() => {
                exportVialHistoryAsCsv(activeUser.vialHistory, activeUser.logs, activeUser.name);
                setFeedback({
                  type: 'success',
                  text: `Exported ${activeUser.name}'s vial history as CSV.`,
                });
              }}
              className="w-full flex items-center justify-between px-4 py-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800/50 hover:border-teal-500 transition-colors cursor-pointer"
            >
              <div className="flex items-center gap-3 text-left">
                <FileSpreadsheet className="w-4 h-4 text-teal-600 dark:text-teal-400" />
                <div>
                  <div className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                    Export Vial History (CSV) · {activeUser.name}
                  </div>
                  <div className="text-xs text-slate-500 dark:text-slate-400">
                    Reconstituted vials, lots &amp; usage ({activeUser.vialHistory.length} records)
                  </div>
                </div>
              </div>
              <span className="font-mono text-xs text-slate-400">.csv</span>
            </button>

            <button
              id="btn-export-schedule-ics"
              type="button"
              onClick={() => {
                const count = exportScheduleAsIcs(
                  activeUser.protocols,
                  activeUser.name,
                  60,
                  activeUser.doseAdjustments
                );
                setFeedback({
                  type: count > 0 ? 'success' : 'error',
                  text:
                    count > 0
                      ? `Exported ${count} scheduled doses (next 60 days) to Calendar (.ics).`
                      : 'No active protocols with scheduled doses to export.',
                });
              }}
              className="w-full flex items-center justify-between px-4 py-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800/50 hover:border-teal-500 transition-colors cursor-pointer"
            >
              <div className="flex items-center gap-3 text-left">
                <CalendarPlus className="w-4 h-4 text-teal-600 dark:text-teal-400" />
                <div>
                  <div className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                    Export Schedule to Calendar · {activeUser.name}
                  </div>
                  <div className="text-xs text-slate-500 dark:text-slate-400">
                    Next 60 days of active doses with 15-min reminders (Apple, Google, Outlook)
                  </div>
                </div>
              </div>
              <span className="font-mono text-xs text-slate-400">.ics</span>
            </button>

            <button
              id="btn-export-logs-ics"
              type="button"
              onClick={() => {
                const count = exportLogsAsIcs(activeUser.logs, activeUser.name);
                setFeedback({
                  type: count > 0 ? 'success' : 'error',
                  text:
                    count > 0
                      ? `Exported ${count} logged doses to Calendar (.ics).`
                      : 'No logged doses to export yet.',
                });
              }}
              className="w-full flex items-center justify-between px-4 py-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800/50 hover:border-teal-500 transition-colors cursor-pointer"
            >
              <div className="flex items-center gap-3 text-left">
                <CalendarDays className="w-4 h-4 text-sky-600 dark:text-sky-400" />
                <div>
                  <div className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                    Export Log History to Calendar · {activeUser.name}
                  </div>
                  <div className="text-xs text-slate-500 dark:text-slate-400">
                    Historical injections with site &amp; notes ({activeUser.logs.length} events)
                  </div>
                </div>
              </div>
              <span className="font-mono text-xs text-slate-400">.ics</span>
            </button>
          </div>

          {/* Danger Zone: Clear Active User Data */}
          <div className="pt-4 border-t border-slate-100 dark:border-slate-800">
            {!confirmClear ? (
              <button
                id="btn-clear-all-data"
                type="button"
                onClick={() => setConfirmClear(true)}
                className="w-full flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl border border-rose-200 dark:border-rose-900/60 bg-rose-50/70 dark:bg-rose-950/30 text-rose-700 dark:text-rose-300 hover:bg-rose-100 dark:hover:bg-rose-950/60 text-sm font-semibold transition-colors cursor-pointer"
              >
                <Trash2 className="w-4 h-4" />
                Clear Data for {activeUser.name}
              </button>
            ) : (
              <div className="p-4 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 space-y-3">
                <p className="text-xs font-medium text-rose-800 dark:text-rose-200">
                  Are you sure? This permanently deletes all protocols, logs, and disabled zones for <strong>{activeUser.name}</strong>.
                </p>
                <div className="flex items-center justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setConfirmClear(false)}
                    className="px-3 py-1.5 rounded-lg text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-white/60 dark:hover:bg-slate-800 cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    id="btn-confirm-clear-all"
                    type="button"
                    onClick={() => {
                      onClearActiveUserData();
                      setConfirmClear(false);
                      onClose();
                    }}
                    className="px-3.5 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-xs font-semibold cursor-pointer"
                  >
                    Yes, Clear Profile Data
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
