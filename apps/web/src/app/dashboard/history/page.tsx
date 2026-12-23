'use client';
import React, { useState, useEffect } from 'react';
import { Card } from '@/components/Card/Card';
import { Badge } from '@/components/Badge/Badge';
import { Button } from '@/components/Button/Button';
import { Input } from '@/components/Input/Input';
import { EmptyState } from '@/components/EmptyState/EmptyState';
import { useWorkspace } from '@/contexts/WorkspaceContext';
import { api } from '@/lib/api';
import { Download, Search, Check } from 'lucide-react';
import styles from './history.module.css';
import { debounce } from 'lodash';

interface HistoryItem {
  id: string;
  type: string;
  date: string;
  time?: string;
  member?: string;
  content: string;
  metadata?: {
    entryCount?: number;
    blockerCount?: number;
    submissionRate?: number;
    totalEntries?: number;
    avgSubmissionRate?: number;
  };
  blockers?: string[];
  blocker?: string;
  tasks?: string[];
  status?: string;
  yesterday?: string;
  today?: string;
}

export default function HistoryPage() {
  const { activeWorkspace } = useWorkspace();
  const [data, setData] = useState<HistoryItem[]>([]);
  const [meta, setMeta] = useState<{ total: number; page: number; limit: number; totalPages: number; }>({ total: 0, page: 1, limit: 20, totalPages: 1 });
  
  const [search, setSearch] = useState('');
  const [keyword, setKeyword] = useState('');
  const [memberId, setMemberId] = useState('');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  
  const [isLoading, setIsLoading] = useState(true);
  const [isExporting, setIsExporting] = useState(false);
  const [members, setMembers] = useState<{ userId: string; user: { name: string } }[]>([]);

  // Fetch workspace members for the dropdown
  useEffect(() => {
    if (!activeWorkspace) return;
    const fetchMembers = async () => {
      try {
        const res = await api(`/workspaces/${activeWorkspace.id}/members`);
        setMembers(res.data);
      } catch (err) {
        console.error('Failed to fetch members', err);
      }
    };
    fetchMembers();
  }, [activeWorkspace]);

  // Debounce search so we don't spam API
  const applyKeyword = React.useMemo(
    () => debounce((value: string) => {
      setKeyword(value);
      setMeta(m => ({ ...m, page: 1 }));
    }, 500),
    []
  );

  useEffect(() => () => applyKeyword.cancel(), [applyKeyword]);

  useEffect(() => {
    if (!activeWorkspace) return;
    let ignore = false; // a slow answer to older filters must not replace a newer one
    const fetchHistory = async () => {
      setIsLoading(true);
      try {
        const params = new URLSearchParams({ page: meta.page.toString() });
        if (keyword) params.append('keyword', keyword);
        if (memberId) params.append('userId', memberId);
        if (startDate) params.append('startDate', startDate);
        if (endDate) params.append('endDate', endDate);

        const res = await api(`/workspaces/${activeWorkspace.id}/history?${params.toString()}`);
        if (ignore) return;
        setData(res.data.data);
        setMeta(res.data.meta);
      } catch (err) {
        console.error('Failed to fetch history', err);
      } finally {
        if (!ignore) setIsLoading(false);
      }
    };
    fetchHistory();
    return () => {
      ignore = true;
    };
  }, [activeWorkspace, meta.page, keyword, memberId, startDate, endDate]);

  const handleSearchChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    setSearch(e.target.value);
    applyKeyword(e.target.value);
  };

  const handleExport = async (type: 'entries' | 'summaries') => {
    if (!activeWorkspace) return;
    try {
      setIsExporting(true);
      const params = new URLSearchParams();
      if (startDate) params.append('startDate', startDate);
      if (endDate) params.append('endDate', endDate);

      const { api } = await import('@/lib/api');
      const response = await api(`/workspaces/${activeWorkspace.id}/export/${type}?${params.toString()}`, {
        method: 'POST',
        responseType: 'blob',
      });

      if (response.status !== 200 && response.status !== 201) {
        throw new Error('Export failed');
      }

      const blob = response.data;
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${type}-${activeWorkspace.name}-${new Date().toISOString().split('T')[0]}.csv`;
      document.body.appendChild(a);
      a.click();
      window.URL.revokeObjectURL(url);
    } catch (err) {
      console.error(err);
      alert('Export failed.');
    } finally {
      setIsExporting(false);
    }
  };

  const grouped = data.reduce<Record<string, HistoryItem[]>>((acc, item) => {
    if (!acc[item.date]) acc[item.date] = [];
    acc[item.date].push(item);
    return acc;
  }, {});

  return (
    <div className={styles.history}>
      <div className={styles.headerRow}>
        <div>
          <h2 className={styles.pageTitle}>History</h2>
          <p className={styles.pageDesc}>Browse past standups, AI summaries, and search by keyword.</p>
        </div>
        <div style={{ display: 'flex', gap: '0.5rem' }}>
          <Button variant="secondary" onClick={() => handleExport('entries')} disabled={isExporting}>
            <Download size={14} /> Export Standups
          </Button>
          <Button variant="secondary" onClick={() => handleExport('summaries')} disabled={isExporting}>
            <Download size={14} /> Export Summaries
          </Button>
        </div>
      </div>

      <div className={styles.filters}>
        <div className={styles.searchWrapper}>
          <Search size={16} className={styles.searchIcon} />
          <input
            type="text"
            className={styles.searchInput}
            placeholder="Search standups by keyword..."
            value={search}
            onChange={handleSearchChange}
          />
        </div>

        <select
          className={styles.filterSelect}
          value={memberId}
          onChange={(e) => { setMemberId(e.target.value); setMeta(m => ({ ...m, page: 1 })); }}
        >
          <option value="">All Members</option>
          {members.map(m => <option key={m.userId} value={m.userId}>{m.user.name}</option>)}
        </select>

        <Input
          type="date"
          className={styles.dateInput}
          value={startDate}
          onChange={(e) => { setStartDate(e.target.value); setMeta(m => ({ ...m, page: 1 })); }}
        />
        <span style={{ color: 'var(--text-secondary)' }}>to</span>
        <Input
          type="date"
          className={styles.dateInput}
          value={endDate}
          onChange={(e) => { setEndDate(e.target.value); setMeta(m => ({ ...m, page: 1 })); }}
        />
      </div>

      {isLoading ? (
        <div style={{ padding: '2rem', textAlign: 'center' }}>Loading history...</div>
      ) : data.length === 0 ? (
        <EmptyState
          icon={<Search size={28} />}
          title="No results found"
          description="Try adjusting your search or filter criteria."
          actionLabel="Clear filters"
          onAction={() => { 
            applyKeyword.cancel();
            setSearch(''); 
            setKeyword('');
            setMemberId('');
            setStartDate('');
            setEndDate('');
            setMeta(m => ({ ...m, page: 1 }));
          }}
        />
      ) : (
        <div className={styles.resultsList}>
          {Object.entries(grouped).map(([date, items]) => (
            <div key={date} className={styles.dateGroup}>
              <div className={styles.dateLabel}>
                {new Date(date + 'T00:00:00').toLocaleDateString('en-US', {
                  weekday: 'long', year: 'numeric', month: 'long', day: 'numeric'
                })}
              </div>

              {items.map((item) => {
                if (item.type === 'weekly_digest') {
                  return (
                    <Card key={item.id} className={styles.summaryCard} style={{ borderLeft: '4px solid var(--accent)' }}>
                      <div className={styles.summaryHeader}>
                        <Badge variant="info">Weekly Digest</Badge>
                        <div className={styles.summaryMeta}>
                          {item.metadata?.totalEntries || 0} entries • {item.metadata?.avgSubmissionRate || 0}% participation
                        </div>
                      </div>
                      <p className={styles.summaryText}>{item.content}</p>
                    </Card>
                  );
                }

                if (item.type === 'summary') {
                  return (
                    <Card key={item.id} className={styles.summaryCard}>
                      <div className={styles.summaryHeader}>
                        <Badge variant="info">AI Summary</Badge>
                        <div className={styles.summaryMeta}>
                          {item.metadata?.entryCount || 0} entries • {item.metadata?.blockerCount || 0} blockers • {item.metadata?.submissionRate || 0}% rate
                        </div>
                      </div>
                      <p className={styles.summaryText}>{item.content}</p>
                    </Card>
                  );
                }

                return (
                  <Card key={item.id} className={styles.standupCard}>
                    <div className={styles.standupHeader}>
                      <div className={styles.standupAuthor}>
                        <div className={styles.avatar}>{(item.member || '?').charAt(0)}</div>
                        <div>
                          <div className={styles.authorName}>{item.member || 'Unknown'}</div>
                          <div className={styles.authorTime}>{item.time}</div>
                        </div>
                      </div>
                      <Badge
                        variant={item.status === 'submitted' ? 'success' : item.status === 'late' ? 'warning' : 'danger'}
                        icon={item.status === 'submitted' ? <Check size={13} strokeWidth={2.8} /> : undefined}
                      >
                        {item.status}
                      </Badge>
                    </div>
                    <div className={styles.standupContent}>
                      <div><span className={styles.fieldLabel}>Yesterday:</span> {item.yesterday}</div>
                      <div><span className={styles.fieldLabel}>Today:</span> {item.today}</div>
                      {item.blocker && (
                        <div className={styles.blockerField}>
                          <span className={styles.fieldLabel} style={{ color: 'var(--sev-high)' }}>Blocker:</span> {item.blocker}
                        </div>
                      )}
                    </div>
                  </Card>
                );
              })}
            </div>
          ))}
        </div>
      )}

      {meta.totalPages > 1 && (
        <div className={styles.pagination}>
          <Button variant="ghost" disabled={meta.page === 1} onClick={() => setMeta(m => ({ ...m, page: m.page - 1 }))}>← Previous</Button>
          <span className={styles.pageInfo}>Page {meta.page} of {meta.totalPages}</span>
          <Button variant="ghost" disabled={meta.page === meta.totalPages} onClick={() => setMeta(m => ({ ...m, page: m.page + 1 }))}>Next →</Button>
        </div>
      )}
    </div>
  );
}
