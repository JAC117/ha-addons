import React, { useEffect, useRef, useState } from 'react';
import {
  Check,
  ChevronDown,
  Edit2,
  Trash2,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import type { UserProfile } from '../types';

interface UserSwitcherProps {
  users: UserProfile[];
  activeUser: UserProfile;
  onSelectUser: (userId: string) => void;
  onAddUser: (name: string, avatarColor: string) => void;
  onRenameUser: (userId: string, name: string, avatarColor: string) => void;
  onDeleteUser: (userId: string) => void;
}

const AVATAR_COLORS = [
  '#0d9488',
  '#0284c7',
  '#059669',
  '#d97706',
  '#4f46e5',
  '#e11d48',
];

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

export const UserSwitcher: React.FC<UserSwitcherProps> = ({
  users,
  activeUser,
  onSelectUser,
  onAddUser,
  onRenameUser,
  onDeleteUser,
}) => {
  const [menuOpen, setMenuOpen] = useState(false);
  const [modalMode, setModalMode] = useState<'add' | 'edit' | null>(null);
  const [editingUserId, setEditingUserId] = useState<string | null>(null);
  const [nameInput, setNameInput] = useState('');
  const [colorInput, setColorInput] = useState(AVATAR_COLORS[0]);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const dropdownRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!menuOpen) return;
    const handleClickOutside = (e: MouseEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
        setConfirmDeleteId(null);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [menuOpen]);

  const openAddModal = () => {
    setMenuOpen(false);
    setModalMode('add');
    setEditingUserId(null);
    setNameInput('');
    setColorInput(AVATAR_COLORS[users.length % AVATAR_COLORS.length]);
  };

  const openEditModal = (u: UserProfile) => {
    setMenuOpen(false);
    setModalMode('edit');
    setEditingUserId(u.id);
    setNameInput(u.name);
    setColorInput(u.avatarColor);
  };

  const handleModalSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = nameInput.trim();
    if (!trimmed) return;
    if (modalMode === 'add') {
      onAddUser(trimmed, colorInput);
    } else if (modalMode === 'edit' && editingUserId) {
      onRenameUser(editingUserId, trimmed, colorInput);
    }
    setModalMode(null);
  };

  return (
    <>
      <div ref={dropdownRef} className="relative">
        <button
          id="btn-user-switcher"
          type="button"
          onClick={() => {
            setMenuOpen((o) => !o);
            setConfirmDeleteId(null);
          }}
          className="inline-flex items-center gap-2 pl-1.5 pr-2.5 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors cursor-pointer"
          title="Switch or manage user profiles"
        >
          <span
            className="w-6 h-6 rounded-lg flex items-center justify-center text-[10px] font-bold text-white shrink-0"
            style={{ backgroundColor: activeUser.avatarColor }}
          >
            {getInitials(activeUser.name)}
          </span>
          <span className="text-xs font-semibold text-slate-700 dark:text-slate-200 max-w-[96px] truncate hidden sm:inline">
            {activeUser.name}
          </span>
          <ChevronDown className="w-3.5 h-3.5 text-slate-400" />
        </button>

        {menuOpen && (
          <div className="absolute right-0 mt-2 w-64 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-xl z-40 overflow-hidden">
            <div className="px-3.5 py-2.5 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between">
              <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                <Users className="w-3.5 h-3.5" /> Profiles ({users.length})
              </span>
            </div>

            <div className="max-h-60 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800/80">
              {users.map((u) => {
                const isActive = u.id === activeUser.id;
                const isConfirmingDelete = confirmDeleteId === u.id;
                return (
                  <div
                    key={u.id}
                    className={`px-3 py-2.5 flex items-center justify-between gap-2 transition-colors ${
                      isActive ? 'bg-teal-50/60 dark:bg-teal-950/30' : 'hover:bg-slate-50 dark:hover:bg-slate-800/50'
                    }`}
                  >
                    {isConfirmingDelete ? (
                      <div className="flex-1 flex items-center justify-between gap-2 text-xs">
                        <span className="text-rose-600 dark:text-rose-400 font-medium truncate">
                          Delete {u.name}?
                        </span>
                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(null)}
                            className="px-2 py-1 rounded text-[11px] text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                          >
                            No
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              onDeleteUser(u.id);
                              setConfirmDeleteId(null);
                            }}
                            className="px-2 py-1 rounded bg-rose-600 text-white text-[11px] font-semibold cursor-pointer"
                          >
                            Delete
                          </button>
                        </div>
                      </div>
                    ) : (
                      <>
                        <button
                          type="button"
                          onClick={() => {
                            onSelectUser(u.id);
                            setMenuOpen(false);
                          }}
                          className="flex items-center gap-2.5 min-w-0 flex-1 text-left cursor-pointer"
                        >
                          <span
                            className="w-7 h-7 rounded-lg flex items-center justify-center text-[11px] font-bold text-white shrink-0"
                            style={{ backgroundColor: u.avatarColor }}
                          >
                            {getInitials(u.name)}
                          </span>
                          <div className="min-w-0">
                            <div className="text-xs font-semibold text-slate-900 dark:text-slate-100 truncate flex items-center gap-1">
                              <span className="truncate">{u.name}</span>
                              {isActive && <Check className="w-3.5 h-3.5 text-teal-600 dark:text-teal-400 shrink-0" />}
                            </div>
                            <div className="text-[10px] text-slate-400">
                              {(() => {
                                const activeCount = u.protocols.filter((p) => !p.deletedAt).length;
                                return `${activeCount} ${activeCount === 1 ? 'protocol' : 'protocols'} · ${u.logs.length} logs`;
                              })()}
                            </div>
                          </div>
                        </button>

                        <div className="flex items-center gap-0.5 shrink-0">
                          <button
                            type="button"
                            onClick={() => openEditModal(u)}
                            title="Rename profile"
                            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                          >
                            <Edit2 className="w-3.5 h-3.5" />
                          </button>
                          {users.length > 1 && (
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteId(u.id)}
                              title="Delete profile"
                              className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 dark:hover:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 cursor-pointer"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      </>
                    )}
                  </div>
                );
              })}
            </div>

            <div className="p-2 border-t border-slate-100 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40">
              <button
                id="btn-add-user"
                type="button"
                onClick={openAddModal}
                className="w-full flex items-center justify-center gap-1.5 py-2 px-3 rounded-xl bg-teal-600 hover:bg-teal-700 text-white text-xs font-semibold transition-colors cursor-pointer"
              >
                <UserPlus className="w-3.5 h-3.5" />
                Add User Profile
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Add / Edit User Modal */}
      {modalMode && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/60 backdrop-blur-xs">
          <div className="w-full max-w-sm bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl shadow-xl overflow-hidden">
            <div className="flex items-center justify-between px-5 py-4 border-b border-slate-100 dark:border-slate-800">
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                {modalMode === 'add' ? 'Add User Profile' : 'Edit User Profile'}
              </h2>
              <button
                type="button"
                onClick={() => setModalMode(null)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleModalSubmit} className="p-5 space-y-4">
              <div className="space-y-1.5">
                <label
                  htmlFor="user-profile-name"
                  className="block text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400"
                >
                  Profile Name
                </label>
                <input
                  id="user-profile-name"
                  type="text"
                  required
                  autoFocus
                  value={nameInput}
                  onChange={(e) => setNameInput(e.target.value)}
                  placeholder="e.g., Alex, Jordan"
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/60 text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:border-teal-500 focus:ring-2 focus:ring-teal-500/20"
                />
              </div>

              <div className="space-y-1.5">
                <span className="block text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  Avatar Color
                </span>
                <div className="flex items-center gap-2.5">
                  {AVATAR_COLORS.map((c) => (
                    <button
                      key={c}
                      type="button"
                      onClick={() => setColorInput(c)}
                      className={`w-7 h-7 rounded-full transition-transform cursor-pointer ${
                        colorInput === c
                          ? 'scale-110 ring-2 ring-offset-2 ring-slate-400 dark:ring-offset-slate-900'
                          : 'opacity-75 hover:opacity-100'
                      }`}
                      style={{ backgroundColor: c }}
                    />
                  ))}
                </div>
              </div>

              <div className="flex items-center justify-end gap-2.5 pt-2 border-t border-slate-100 dark:border-slate-800">
                <button
                  type="button"
                  onClick={() => setModalMode(null)}
                  className="px-4 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  id="btn-save-user-profile"
                  type="submit"
                  className="px-4 py-2 rounded-xl bg-teal-600 hover:bg-teal-700 text-white text-xs font-semibold shadow-xs transition-colors cursor-pointer"
                >
                  {modalMode === 'add' ? 'Create Profile' : 'Save Changes'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </>
  );
};
