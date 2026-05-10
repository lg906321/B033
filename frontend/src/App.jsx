import { useState, useEffect, useRef, useCallback, useMemo } from 'react'
import {
  Chart as ChartJS,
  CategoryScale,
  LinearScale,
  PointElement,
  LineElement,
  BarElement,
  Title,
  Tooltip,
  Legend,
  Filler
} from 'chart.js'
import { Line, Bar } from 'react-chartjs-2'
import './App.css'

ChartJS.register(
  CategoryScale,
  LinearScale,
  PointElement,
  LineElement,
  BarElement,
  Title,
  Tooltip,
  Legend,
  Filler
)

const MAX_DATA_POINTS = 30
const REFRESH_INTERVAL = 10000
const HISTORY_PERSIST_INTERVAL = 60000

const STORAGE_KEY = 'game-server-monitor-config'
const ALERT_HISTORY_KEY = 'game-server-alert-history'
const METRICS_HISTORY_KEY = 'game-server-metrics-history'
const ALERT_COOLDOWN = 60000

const DATA_TIERS = [
  { name: 'raw', intervalMs: 60 * 1000, maxAgeMs: 24 * 60 * 60 * 1000, label: '原始 (1分钟)' },
  { name: '5min', intervalMs: 5 * 60 * 1000, maxAgeMs: 3 * 24 * 60 * 60 * 1000, label: '5分钟' },
  { name: '15min', intervalMs: 15 * 60 * 1000, maxAgeMs: 7 * 24 * 60 * 60 * 1000, label: '15分钟' },
  { name: '1hour', intervalMs: 60 * 60 * 1000, maxAgeMs: 30 * 24 * 60 * 60 * 1000, label: '1小时' },
  { name: 'daily', intervalMs: 24 * 60 * 60 * 1000, maxAgeMs: 90 * 24 * 60 * 60 * 1000, label: '每日归档' }
]

const TIME_RANGE_OPTIONS = [
  { value: '1h', label: '最近 1 小时', ms: 60 * 60 * 1000, maxPoints: 60 },
  { value: '3h', label: '最近 3 小时', ms: 3 * 60 * 60 * 1000, maxPoints: 180 },
  { value: '6h', label: '最近 6 小时', ms: 6 * 60 * 60 * 1000, maxPoints: 300 },
  { value: '12h', label: '最近 12 小时', ms: 12 * 60 * 60 * 1000, maxPoints: 400 },
  { value: '24h', label: '最近 24 小时', ms: 24 * 60 * 60 * 1000, maxPoints: 500 },
  { value: '3d', label: '最近 3 天', ms: 3 * 24 * 60 * 60 * 1000, maxPoints: 600 },
  { value: '7d', label: '最近 7 天', ms: 7 * 24 * 60 * 60 * 1000, maxPoints: 700 },
  { value: '30d', label: '最近 30 天', ms: 30 * 24 * 60 * 60 * 1000, maxPoints: 800 },
  { value: '90d', label: '最近 90 天', ms: 90 * 24 * 60 * 60 * 1000, maxPoints: 900 }
]

const DEFAULT_CONFIG = {
  servers: [
    { id: 'server-001', name: '游戏服务器 1', url: 'http://localhost:8080', color: '#6366f1', cpuThreshold: 80, memoryThreshold: 85, enabled: true },
    { id: 'server-002', name: '游戏服务器 2', url: 'http://localhost:8081', color: '#22c55e', cpuThreshold: 80, memoryThreshold: 85, enabled: true }
  ],
  globalSettings: {
    browserNotifications: false,
    soundEnabled: false
  }
}

const COLOR_PALETTE = [
  '#6366f1', '#22c55e', '#f59e0b', '#ef4444', '#8b5cf6',
  '#06b6d4', '#ec4899', '#84cc16', '#f97316', '#14b8a6'
]

function parseMetrics(text) {
  let cpu = null
  let memory = null
  const lines = text.split('\n')
  for (const line of lines) {
    if (line.includes('server_cpu_usage') && !line.startsWith('#')) {
      const parts = line.trim().split(/\s+/)
      if (parts.length >= 2) {
        cpu = parseFloat(parts[parts.length - 1])
      }
    }
    if (line.includes('server_memory_usage') && !line.startsWith('#')) {
      const parts = line.trim().split(/\s+/)
      if (parts.length >= 2) {
        memory = parseFloat(parts[parts.length - 1])
      }
    }
  }
  return { cpu, memory }
}

function getTimeLabel(timestamp) {
  const date = timestamp ? new Date(timestamp) : new Date()
  return date.toLocaleTimeString('zh-CN', {
    hour: '2-digit', minute: '2-digit', second: '2-digit'
  })
}

function getFullDateTime(timestamp) {
  const date = timestamp ? new Date(timestamp) : new Date()
  return date.toLocaleString('zh-CN', {
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit'
  })
}

function getDateKey(timestamp) {
  const date = new Date(timestamp)
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

function formatTimeForChart(timestamp, precision) {
  const date = new Date(timestamp)
  if (precision && precision >= 24 * 60 * 60 * 1000) {
    return `${date.getMonth() + 1}/${date.getDate()}`
  }
  return `${date.getMonth() + 1}/${date.getDate()} ${date.getHours()}:${String(date.getMinutes()).padStart(2, '0')}`
}

function formatBytes(bytes) {
  if (bytes === 0) return '0 B'
  const k = 1024
  const sizes = ['B', 'KB', 'MB', 'GB']
  const i = Math.floor(Math.log(bytes) / Math.log(k))
  return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i]
}

function getBucketStart(timestamp, intervalMs) {
  return Math.floor(timestamp / intervalMs) * intervalMs
}

function loadConfig() {
  try {
    const saved = localStorage.getItem(STORAGE_KEY)
    if (saved) {
      const parsed = JSON.parse(saved)
      return {
        ...DEFAULT_CONFIG,
        servers: (parsed.servers || DEFAULT_CONFIG.servers).map(s => ({
          ...s,
          cpuThreshold: s.cpuThreshold ?? 80,
          memoryThreshold: s.memoryThreshold ?? 85,
          enabled: s.enabled ?? true
        })),
        globalSettings: { ...DEFAULT_CONFIG.globalSettings, ...(parsed.globalSettings || {}) }
      }
    }
  } catch (e) { console.warn('Load config failed:', e) }
  return DEFAULT_CONFIG
}

function loadAlertHistory() {
  try {
    const saved = localStorage.getItem(ALERT_HISTORY_KEY)
    if (saved) {
      return JSON.parse(saved).slice(-100)
    }
  } catch (e) { console.warn('Load alert history failed:', e) }
  return []
}

function createEmptyHistory() {
  return {
    raw: [],
    '5min': [],
    '15min': [],
    '1hour': [],
    daily: [],
    lastDownsample: 0
  }
}

function loadMetricsHistory() {
  try {
    const saved = localStorage.getItem(METRICS_HISTORY_KEY)
    if (saved) {
      const history = JSON.parse(saved)
      const now = Date.now()
      const cleaned = {}

      for (const [serverId, serverHistory] of Object.entries(history)) {
        if (!serverHistory.raw) {
          cleaned[serverId] = { ...createEmptyHistory(), raw: serverHistory || [] }
          continue
        }

        cleaned[serverId] = { ...createEmptyHistory(), ...serverHistory }

        for (const tier of DATA_TIERS) {
          const cutoff = now - tier.maxAgeMs
          if (cleaned[serverId][tier.name]) {
            cleaned[serverId][tier.name] = cleaned[serverId][tier.name].filter(d => d.timestamp >= cutoff)
          }
        }
      }

      return cleaned
    }
  } catch (e) { console.warn('Load metrics history failed:', e) }
  return {}
}

function saveMetricsHistory(history) {
  try {
    localStorage.setItem(METRICS_HISTORY_KEY, JSON.stringify(history))
  } catch (e) { console.warn('Save metrics history failed:', e) }
}

function aggregateBucket(points, bucketStart) {
  const validPoints = points.filter(p => p.cpu !== null && p.memory !== null)
  if (validPoints.length === 0) return null

  const cpuValues = validPoints.map(p => p.cpu)
  const memoryValues = validPoints.map(p => p.memory)

  return {
    timestamp: bucketStart,
    cpu: cpuValues.reduce((a, b) => a + b, 0) / cpuValues.length,
    memory: memoryValues.reduce((a, b) => a + b, 0) / memoryValues.length,
    cpuMax: Math.max(...cpuValues),
    cpuMin: Math.min(...cpuValues),
    memoryMax: Math.max(...memoryValues),
    memoryMin: Math.min(...memoryValues),
    count: validPoints.length
  }
}

function downsampleToTier(serverHistory, sourceTierName, targetTierName, targetInterval, now) {
  const sourceData = serverHistory[sourceTierName] || []
  const targetData = serverHistory[targetTierName] || []
  const targetTier = DATA_TIERS.find(t => t.name === targetTierName)
  const cutoff = now - targetTier.maxAgeMs

  const buckets = new Map()

  sourceData.forEach(point => {
    if (point.timestamp < cutoff) return
    const bucketStart = getBucketStart(point.timestamp, targetInterval)
    if (!buckets.has(bucketStart)) {
      buckets.set(bucketStart, [])
    }
    buckets.get(bucketStart).push(point)
  })

  const existingBuckets = new Set(targetData.map(d => d.timestamp))

  const newAggregates = []
  for (const [bucketStart, points] of buckets) {
    if (!existingBuckets.has(bucketStart)) {
      const aggregate = aggregateBucket(points, bucketStart)
      if (aggregate) {
        newAggregates.push(aggregate)
      }
    }
  }

  const result = [...targetData, ...newAggregates]
    .filter(d => d.timestamp >= cutoff)
    .sort((a, b) => a.timestamp - b.timestamp)

  return result
}

function runDownsampling(history) {
  const now = Date.now()
  const result = {}
  let somethingChanged = false

  for (const [serverId, serverHistory] of Object.entries(history)) {
    result[serverId] = { ...serverHistory }

    const pipeline = [
      { source: 'raw', target: '5min', interval: DATA_TIERS[1].intervalMs },
      { source: '5min', target: '15min', interval: DATA_TIERS[2].intervalMs },
      { source: '15min', target: '1hour', interval: DATA_TIERS[3].intervalMs },
      { source: '1hour', target: 'daily', interval: DATA_TIERS[4].intervalMs }
    ]

    for (const { source, target, interval } of pipeline) {
      const newData = downsampleToTier(result[serverId], source, target, interval, now)
      if (newData.length !== (result[serverId][target]?.length || 0)) {
        result[serverId][target] = newData
        somethingChanged = true
      }
    }

    result[serverId].lastDownsample = now
  }

  return { history: result, changed: somethingChanged }
}

function selectBestTier(timeRangeMs, maxPoints) {
  const now = Date.now()
  const targetPointsPerHour = maxPoints / (timeRangeMs / (60 * 60 * 1000))

  for (let i = 0; i < DATA_TIERS.length - 1; i++) {
    const tier = DATA_TIERS[i]
    const pointsAtTier = timeRangeMs / tier.intervalMs
    if (pointsAtTier <= maxPoints) {
      return tier
    }
  }

  return DATA_TIERS[DATA_TIERS.length - 1]
}

function queryHistory(history, serverId, startTime, endTime, maxPoints = 500) {
  const serverHistory = history[serverId]
  if (!serverHistory) return { data: [], tier: null }

  const timeRangeMs = endTime - startTime
  const targetTier = selectBestTier(timeRangeMs, maxPoints)
  const tierData = serverHistory[targetTier.name] || []

  const filtered = tierData.filter(d => d.timestamp >= startTime && d.timestamp <= endTime)

  if (filtered.length > maxPoints) {
    const step = Math.ceil(filtered.length / maxPoints)
    const sampled = []
    for (let i = 0; i < filtered.length; i += step) {
      const slice = filtered.slice(i, i + step)
      if (slice.length === 1) {
        sampled.push(slice[0])
      } else {
        const agg = aggregateBucket(slice, slice[0].timestamp)
        if (agg) sampled.push(agg)
      }
    }
    return { data: sampled, tier: targetTier, tierLabel: `${targetTier.label} (降采样)` }
  }

  return { data: filtered, tier: targetTier, tierLabel: targetTier.label }
}

function getStorageStats(history) {
  let totalSize = 0
  const byTier = {}
  const byServer = {}

  for (const [serverId, serverHistory] of Object.entries(history)) {
    byServer[serverId] = { count: 0, size: 0 }
    for (const tier of DATA_TIERS) {
      const data = serverHistory[tier.name] || []
      const count = data.length
      const size = JSON.stringify(data).length
      if (!byTier[tier.name]) byTier[tier.name] = { count: 0, size: 0 }
      byTier[tier.name].count += count
      byTier[tier.name].size += size
      byServer[serverId].count += count
      byServer[serverId].size += size
      totalSize += size
    }
  }

  return { totalSize, byTier, byServer }
}

function playAlertSound() {
  try {
    const audioCtx = new (window.AudioContext || window.webkitAudioContext)()
    const oscillator = audioCtx.createOscillator()
    const gainNode = audioCtx.createGain()
    oscillator.connect(gainNode)
    gainNode.connect(audioCtx.destination)
    oscillator.frequency.value = 880
    oscillator.type = 'sine'
    gainNode.gain.setValueAtTime(0.3, audioCtx.currentTime)
    gainNode.gain.exponentialRampToValueAtTime(0.01, audioCtx.currentTime + 0.3)
    oscillator.start(audioCtx.currentTime)
    oscillator.stop(audioCtx.currentTime + 0.3)
  } catch (e) { console.warn('Sound not supported') }
}

function sendBrowserNotification(title, body) {
  if ('Notification' in window && Notification.permission === 'granted') {
    new Notification(title, {
      body,
      icon: '⚠️',
      tag: 'game-server-alert'
    })
  }
}

function requestNotificationPermission() {
  if ('Notification' in window && Notification.permission === 'default') {
    return Notification.requestPermission()
  }
  return Promise.resolve(Notification.permission)
}

function calculateStats(data) {
  if (!data || data.length === 0) return null
  const cpuValues = data.filter(d => d.cpu !== null).map(d => d.cpu)
  const memoryValues = data.filter(d => d.memory !== null).map(d => d.memory)
  if (cpuValues.length === 0) return null
  return {
    count: cpuValues.length,
    cpu: {
      avg: cpuValues.reduce((a, b) => a + b, 0) / cpuValues.length,
      max: Math.max(...cpuValues),
      min: Math.min(...cpuValues)
    },
    memory: {
      avg: memoryValues.length > 0 ? memoryValues.reduce((a, b) => a + b, 0) / memoryValues.length : 0,
      max: memoryValues.length > 0 ? Math.max(...memoryValues) : 0,
      min: memoryValues.length > 0 ? Math.min(...memoryValues) : 0
    }
  }
}

function AlertBadge({ alerts, onClick }) {
  const activeCount = alerts.filter(a => a.active).length
  if (activeCount === 0) return null

  return (
    <button className="alert-badge-btn" onClick={onClick} title="查看告警">
      <span className="alert-icon">🔔</span>
      <span className="alert-count">{activeCount}</span>
    </button>
  )
}

function AlertPanel({ alerts, alertHistory, onDismiss, onDismissAll, isOpen, onToggle, onClearHistory }) {
  const [activeTab, setActiveTab] = useState('active')
  const activeAlerts = alerts.filter(a => a.active)
  const inactiveAlerts = alerts.filter(a => !a.active)

  return (
    <>
      <button className="panel-trigger" onClick={onToggle} title="告警历史">
        <span>📋</span>
      </button>

      {isOpen && (
        <div className="alert-panel-overlay" onClick={onToggle}>
          <div className="alert-panel" onClick={e => e.stopPropagation()}>
            <div className="panel-header">
              <h3>告警中心</h3>
              <button className="panel-close" onClick={onToggle}>×</button>
            </div>

            <div className="panel-tabs">
              <button className={`panel-tab ${activeTab === 'active' ? 'active' : ''}`} onClick={() => setActiveTab('active')}>
                活跃告警 ({activeAlerts.length})
              </button>
              <button className={`panel-tab ${activeTab === 'resolved' ? 'active' : ''}`} onClick={() => setActiveTab('resolved')}>
                已恢复 ({inactiveAlerts.length})
              </button>
              <button className={`panel-tab ${activeTab === 'history' ? 'active' : ''}`} onClick={() => setActiveTab('history')}>
                历史 ({alertHistory.length})
              </button>
            </div>

            <div className="panel-content">
              {activeTab === 'active' && <AlertList alerts={activeAlerts} emptyText="暂无活跃告警" showDismiss onDismiss={onDismiss} onDismissAll={onDismissAll} />}
              {activeTab === 'resolved' && <AlertList alerts={inactiveAlerts} emptyText="暂无已恢复告警" />}
              {activeTab === 'history' && <AlertHistoryList history={alertHistory} onClear={onClearHistory} />}
            </div>
          </div>
        </div>
      )}
    </>
  )
}

function AlertList({ alerts, emptyText, showDismiss, onDismiss, onDismissAll }) {
  if (alerts.length === 0) {
    return <div className="alert-empty">{emptyText}</div>
  }

  return (
    <div>
      {showDismiss && alerts.length > 0 && (
        <div className="alert-actions">
          <button className="btn-dismiss-all" onClick={onDismissAll}>全部忽略</button>
        </div>
      )}
      <div className="alert-list">
        {alerts.slice().reverse().map(alert => (
          <AlertItem key={alert.id} alert={alert} showDismiss={showDismiss} onDismiss={onDismiss} />
        ))}
      </div>
    </div>
  )
}

function AlertHistoryList({ history, onClear }) {
  if (history.length === 0) {
    return <div className="alert-empty">暂无历史告警</div>
  }

  return (
    <div>
      <div className="alert-actions">
        <button className="btn-clear-history" onClick={onClear}>清空历史</button>
      </div>
      <div className="alert-list">
        {history.slice().reverse().map((alert, idx) => (
          <div key={idx} className="alert-item history-item">
            <div className="alert-item-header">
              <span className={`alert-type ${alert.type}`}>
                {alert.type === 'cpu' ? 'CPU' : alert.type === 'memory' ? '内存' : '离线'}
              </span>
              <span className="alert-server">{alert.serverName}</span>
            </div>
            <div className="alert-message">{alert.message}</div>
            <div className="alert-time">{alert.time}</div>
          </div>
        ))}
      </div>
    </div>
  )
}

function AlertItem({ alert, showDismiss, onDismiss }) {
  const typeText = alert.type === 'cpu' ? 'CPU' : alert.type === 'memory' ? '内存' : '离线'
  const typeColor = alert.type === 'cpu' ? '#f59e0b' : alert.type === 'memory' ? '#ef4444' : '#6b7280'

  return (
    <div className={`alert-item ${alert.active ? 'active' : 'resolved'}`}>
      <div className="alert-item-header">
        <span className="alert-type" style={{ backgroundColor: typeColor + '20', color: typeColor }}>
          {typeText}
        </span>
        <span className="alert-server">{alert.serverName}</span>
        {alert.active && <span className="alert-pulse"></span>}
      </div>
      <div className="alert-message">{alert.message}</div>
      <div className="alert-item-footer">
        <span className="alert-time">{alert.time}</span>
        {showDismiss && <button className="btn-dismiss" onClick={() => onDismiss(alert.id)}>忽略</button>}
      </div>
    </div>
  )
}

function StorageStatsPanel({ history, onClose, onClearAll, onClearOlder }) {
  const stats = useMemo(() => getStorageStats(history), [history])

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal-content storage-modal" onClick={e => e.stopPropagation()}>
        <div className="panel-header">
          <h3>💾 数据存储管理</h3>
          <button className="panel-close" onClick={onClose}>×</button>
        </div>

        <div className="storage-overview">
          <div className="storage-total">
            <span className="storage-label">总存储大小</span>
            <span className="storage-value">{formatBytes(stats.totalSize)}</span>
          </div>
        </div>

        <h4 className="storage-section-title">按数据层级</h4>
        <div className="storage-tier-list">
          {DATA_TIERS.map(tier => {
            const tierStats = stats.byTier[tier.name] || { count: 0, size: 0 }
            return (
              <div key={tier.name} className="storage-tier-item">
                <span className="storage-tier-name">{tier.label}</span>
                <span className="storage-tier-meta">
                  {tierStats.count} 个点 · {formatBytes(tierStats.size)}
                </span>
              </div>
            )
          })}
        </div>

        <div className="storage-info-box">
          <p><strong>降采样策略：</strong></p>
          <ul className="storage-policy-list">
            <li><span className="policy-badge raw">原始 1分钟</span> 保留 1 天</li>
            <li><span className="policy-badge">5分钟聚合</span> 保留 3 天</li>
            <li><span className="policy-badge">15分钟聚合</span> 保留 7 天</li>
            <li><span className="policy-badge">1小时聚合</span> 保留 30 天</li>
            <li><span className="policy-badge archive">每日归档</span> 保留 90 天</li>
          </ul>
        </div>

        <div className="storage-actions">
          <button className="btn-secondary" onClick={() => onClearOlder(7)}>清理 7 天前数据</button>
          <button className="btn-secondary danger" onClick={() => onClearOlder(1)}>清理 1 天前数据</button>
          <button className="btn-danger" onClick={onClearAll}>清空所有历史数据</button>
        </div>
      </div>
    </div>
  )
}

function HistoryView({ metricsHistory, servers, onClose, onOpenStorage }) {
  const [selectedServers, setSelectedServers] = useState(servers.map(s => s.id))
  const [timeRange, setTimeRange] = useState('6h')
  const [metricType, setMetricType] = useState('cpu')
  const [viewType, setViewType] = useState('line')
  const [isExporting, setIsExporting] = useState(false)

  const now = Date.now()
  const rangeOption = TIME_RANGE_OPTIONS.find(o => o.value === timeRange)
  const startTime = now - (rangeOption?.ms || 6 * 60 * 60 * 1000)
  const maxPoints = rangeOption?.maxPoints || 500

  const queryResults = useMemo(() => {
    const results = {}
    selectedServers.forEach(serverId => {
      const { data, tier, tierLabel } = queryHistory(metricsHistory, serverId, startTime, now, maxPoints)
      results[serverId] = { data, tier, tierLabel }
    })
    return results
  }, [metricsHistory, selectedServers, startTime, now, maxPoints])

  const selectedTier = selectedServers.length > 0 ? queryResults[selectedServers[0]]?.tier : null

  const getChartData = () => {
    const firstServer = selectedServers[0]
    const baseResult = queryResults[firstServer]
    if (!baseResult || !baseResult.data || baseResult.data.length === 0) return null

    const baseData = baseResult.data
    const labels = baseData.map(d => formatTimeForChart(d.timestamp, selectedTier?.intervalMs))

    const datasets = selectedServers.map(serverId => {
      const result = queryResults[serverId]
      if (!result || !result.data) return null
      const server = servers.find(s => s.id === serverId)
      if (!server) return null

      const values = result.data.map(d => {
        if (metricType === 'cpu') return d.cpu
        if (metricType === 'memory') return d.memory
        return null
      })

      const maxValues = result.data.map(d => {
        if (metricType === 'cpu') return d.cpuMax
        if (metricType === 'memory') return d.memoryMax
        return null
      })

      return {
        label: `${server.name} - ${metricType === 'cpu' ? 'CPU' : '内存'}`,
        data: values,
        borderColor: server.color,
        backgroundColor: viewType === 'bar' ? server.color + '60' : server.color + '15',
        borderWidth: 2,
        tension: 0.35,
        fill: viewType === 'line',
        pointRadius: selectedTier?.intervalMs >= 60 * 60 * 1000 ? 3 : 1,
        pointHoverRadius: 5
      }
    }).filter(Boolean)

    return { labels, datasets }
  }

  const chartData = getChartData()

  const chartOptions = {
    responsive: true,
    maintainAspectRatio: false,
    interaction: { mode: 'index', intersect: false },
    plugins: {
      legend: { position: 'top', labels: { color: '#e5e7eb', font: { size: 12 }, padding: 15, boxWidth: 12 } },
      tooltip: {
        backgroundColor: 'rgba(17, 24, 39, 0.95)',
        titleColor: '#f9fafb',
        bodyColor: '#e5e7eb',
        callbacks: {
          label: (ctx) => {
            const pointData = queryResults[selectedServers[ctx.datasetIndex]]?.data[ctx.dataIndex]
            const baseText = `${ctx.dataset.label}: ${ctx.raw !== null ? ctx.raw.toFixed(1) + '%' : '无数据'}`
            if (pointData && pointData.cpuMax !== undefined) {
              const maxVal = metricType === 'cpu' ? pointData.cpuMax : pointData.memoryMax
              const minVal = metricType === 'cpu' ? pointData.cpuMin : pointData.memoryMin
              return `${baseText} (范围: ${minVal.toFixed(1)}% - ${maxVal.toFixed(1)}%, ${pointData.count}样本)`
            }
            return baseText
          }
        }
      }
    },
    scales: {
      x: { grid: { color: 'rgba(75, 85, 99, 0.2)' }, ticks: { color: '#9ca3af', maxRotation: 45, minRotation: 45 } },
      y: {
        min: 0, max: 100,
        grid: { color: 'rgba(75, 85, 99, 0.2)' },
        ticks: { color: '#9ca3af', callback: (value) => `${value}%` },
        title: { display: true, text: `使用率 (%)`, color: '#9ca3af' }
      }
    }
  }

  const exportData = () => {
    setIsExporting(true)
    setTimeout(() => {
      const exportObj = {}
      for (const serverId of selectedServers) {
        const info = queryResults[serverId]
        const server = servers.find(s => s.id === serverId)
        if (!server) continue
        exportObj[server.name] = {
          tier: info?.tierLabel,
          data: (info?.data || []).map(d => ({
            time: getFullDateTime(d.timestamp),
            cpu: d.cpu,
            memory: d.memory,
            cpuMax: d.cpuMax,
            cpuMin: d.cpuMin,
            memoryMax: d.memoryMax,
            memoryMin: d.memoryMin,
            count: d.count
          }))
        }
      }

      const blob = new Blob([JSON.stringify(exportObj, null, 2)], { type: 'application/json' })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = `metrics-history-${new Date().toISOString().slice(0, 10)}.json`
      a.click()
      URL.revokeObjectURL(url)
      setIsExporting(false)
    }, 100)
  }

  const toggleServer = (serverId) => {
    if (selectedServers.includes(serverId)) {
      if (selectedServers.length > 1) {
        setSelectedServers(prev => prev.filter(id => id !== serverId))
      }
    } else {
      setSelectedServers(prev => [...prev, serverId])
    }
  }

  const activeTierLabel = selectedServers.length > 0 ? queryResults[selectedServers[0]]?.tierLabel : null

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="history-modal" onClick={e => e.stopPropagation()}>
        <div className="history-header">
          <div className="history-header-left">
            <h3>📊 历史数据查询</h3>
            {activeTierLabel && (
              <span className="tier-badge">精度: {activeTierLabel}</span>
            )}
          </div>
          <div className="history-header-actions">
            <button className="btn-storage-management" onClick={onOpenStorage} title="存储管理">
              💾 存储管理
            </button>
            <button className="panel-close" onClick={onClose}>×</button>
          </div>
        </div>

        <div className="history-filters">
          <div className="filter-group">
            <label>服务器</label>
            <div className="server-checkboxes">
              {servers.map(server => (
                <label key={server.id} className="checkbox-label inline">
                  <input
                    type="checkbox"
                    checked={selectedServers.includes(server.id)}
                    onChange={() => toggleServer(server.id)}
                  />
                  <span style={{ color: server.color }}>{server.name}</span>
                </label>
              ))}
            </div>
          </div>

          <div className="filter-row">
            <div className="filter-group small">
              <label>时间范围</label>
              <select value={timeRange} onChange={e => setTimeRange(e.target.value)} className="filter-select">
                {TIME_RANGE_OPTIONS.map(opt => (
                  <option key={opt.value} value={opt.value}>{opt.label}</option>
                ))}
              </select>
            </div>

            <div className="filter-group small">
              <label>指标类型</label>
              <select value={metricType} onChange={e => setMetricType(e.target.value)} className="filter-select">
                <option value="cpu">CPU 使用率</option>
                <option value="memory">内存使用率</option>
              </select>
            </div>

            <div className="filter-group small">
              <label>图表类型</label>
              <select value={viewType} onChange={e => setViewType(e.target.value)} className="filter-select">
                <option value="line">折线图</option>
                <option value="bar">柱状图</option>
              </select>
            </div>
          </div>
        </div>

        <div className="history-chart-container">
          {chartData ? (
            <div className="history-chart">
              {viewType === 'line' ? (
                <Line data={chartData} options={chartOptions} />
              ) : (
                <Bar data={chartData} options={chartOptions} />
              )}
            </div>
          ) : (
            <div className="history-empty">
              <span>📈</span>
              <p>暂无历史数据</p>
              <p className="history-empty-hint">数据每 60 秒自动保存一次，请稍后重试</p>
            </div>
          )}
        </div>

        <div className="history-stats">
          {selectedServers.map(serverId => {
            const result = queryResults[serverId]
            const server = servers.find(s => s.id === serverId)
            const stats = result ? calculateStats(result.data) : null
            return (
              <div key={serverId} className="stat-card mini" style={{ borderLeftColor: server?.color }}>
                <div className="stat-card-title" style={{ color: server?.color }}>
                  {server?.name}
                </div>
                {stats ? (
                  <div className="stat-card-grid">
                    <div className="stat-item">
                      <span className="stat-item-label">数据点</span>
                      <span className="stat-item-value">{stats.count}</span>
                    </div>
                    <div className="stat-item">
                      <span className="stat-item-label">CPU 平均</span>
                      <span className="stat-item-value">{stats.cpu.avg.toFixed(1)}%</span>
                    </div>
                    <div className="stat-item">
                      <span className="stat-item-label">CPU 最高</span>
                      <span className="stat-item-value warning">{stats.cpu.max.toFixed(1)}%</span>
                    </div>
                    <div className="stat-item">
                      <span className="stat-item-label">内存平均</span>
                      <span className="stat-item-value">{stats.memory.avg.toFixed(1)}%</span>
                    </div>
                    <div className="stat-item">
                      <span className="stat-item-label">内存最高</span>
                      <span className="stat-item-value danger">{stats.memory.max.toFixed(1)}%</span>
                    </div>
                  </div>
                ) : (
                  <span className="stat-card-empty">暂无数据</span>
                )}
              </div>
            )
          })}
        </div>

        <div className="history-footer">
          <button className="btn-secondary" onClick={onClose}>关闭</button>
          <button className="btn-primary" onClick={exportData} disabled={isExporting || !chartData}>
            {isExporting ? '导出中...' : '导出 JSON'}
          </button>
        </div>
      </div>
    </div>
  )
}

function ServerCard({ server, data, alerts, onRemove, onConfigure }) {
  const statusColor = data.status === 'online' ? '#22c55e' : data.status === 'offline' ? '#ef4444' : '#f59e0b'
  const statusText = data.status === 'online' ? '在线' : data.status === 'offline' ? '离线' : '连接中'

  const cpuAlert = alerts.find(a => a.serverId === server.id && a.type === 'cpu' && a.active)
  const memoryAlert = alerts.find(a => a.serverId === server.id && a.type === 'memory' && a.active)
  const hasAlerts = cpuAlert || memoryAlert

  const cpuColor = cpuAlert ? '#f59e0b' : server.color
  const memoryColor = memoryAlert ? '#ef4444' : '#22c55e'

  const chartData = {
    labels: data.labels,
    datasets: [
      {
        label: 'CPU 使用率 (%)',
        data: data.cpuHistory,
        borderColor: cpuColor,
        backgroundColor: cpuColor + '15',
        borderWidth: 2, tension: 0.4, fill: true, pointRadius: 2, pointHoverRadius: 4
      },
      {
        label: '内存 使用率 (%)',
        data: data.memoryHistory,
        borderColor: memoryColor,
        backgroundColor: memoryColor + '10',
        borderWidth: 2, tension: 0.4, fill: true, pointRadius: 2, pointHoverRadius: 4,
        borderDash: [5, 5]
      }
    ]
  }

  const chartOptions = {
    responsive: true, maintainAspectRatio: false,
    interaction: { mode: 'index', intersect: false },
    plugins: { legend: { position: 'top', labels: { color: '#e5e7eb', font: { size: 11 }, padding: 15 } } },
    scales: {
      x: { grid: { color: 'rgba(75, 85, 99, 0.2)' }, ticks: { color: '#9ca3af', maxRotation: 45, minRotation: 45, font: { size: 10 } } },
      y: { min: 0, max: 100, grid: { color: 'rgba(75, 85, 99, 0.2)' }, ticks: { color: '#9ca3af', callback: (value) => `${value}%`, font: { size: 10 } } }
    }
  }

  return (
    <div className={`server-card ${hasAlerts ? 'alerting' : ''}`} style={{ borderTopColor: hasAlerts ? '#f59e0b' : server.color }}>
      <div className="server-card-header">
        <div className="server-title-row">
          <div className="server-color-dot" style={{ backgroundColor: hasAlerts ? '#f59e0b' : server.color }}></div>
          <span className="server-name">{server.name}</span>
          <span className="server-badge" style={{ backgroundColor: statusColor + '30', color: statusColor }}>
            {statusText}
          </span>
          {hasAlerts && <span className="alert-indicator">⚠️</span>}
        </div>
        <div className="server-url">{server.url}</div>
      </div>

      <div className="server-thresholds">
        <span className="threshold-tag">阈值: CPU {server.cpuThreshold}% / 内存 {server.memoryThreshold}%</span>
      </div>

      <div className="server-stats">
        <div className={`mini-stat ${cpuAlert ? 'alerting' : ''}`}>
          <div className="mini-label-row">
            <span className="mini-label">CPU</span>
            <span className="mini-threshold">阈值 {server.cpuThreshold}%</span>
          </div>
          <div className="mini-value" style={{ color: cpuColor }}>
            {data.cpu !== null ? `${data.cpu.toFixed(1)}%` : '--'}
          </div>
          <div className="mini-bar">
            <div className="threshold-line" style={{ left: `${server.cpuThreshold}%` }}></div>
            <div className="mini-bar-fill" style={{ width: `${Math.min(data.cpu || 0, 100)}%`, backgroundColor: cpuColor }}></div>
          </div>
          {cpuAlert && <div className="mini-alert">{cpuAlert.message}</div>}
        </div>
        <div className={`mini-stat ${memoryAlert ? 'alerting' : ''}`}>
          <div className="mini-label-row">
            <span className="mini-label">内存</span>
            <span className="mini-threshold">阈值 {server.memoryThreshold}%</span>
          </div>
          <div className="mini-value" style={{ color: memoryColor }}>
            {data.memory !== null ? `${data.memory.toFixed(1)}%` : '--'}
          </div>
          <div className="mini-bar">
            <div className="threshold-line" style={{ left: `${server.memoryThreshold}%` }}></div>
            <div className="mini-bar-fill" style={{ width: `${Math.min(data.memory || 0, 100)}%`, backgroundColor: memoryColor }}></div>
          </div>
          {memoryAlert && <div className="mini-alert">{memoryAlert.message}</div>}
        </div>
      </div>

      <div className="server-chart">
        <Line data={chartData} options={chartOptions} />
      </div>

      <button className="config-btn" onClick={() => onConfigure(server)} title="配置阈值">⚙️</button>
      <button className="remove-btn" onClick={() => onRemove(server.id)} title="移除服务器">×</button>
    </div>
  )
}

function ServerModal({ isOpen, onClose, onSave, servers, editingServer }) {
  const [name, setName] = useState('')
  const [url, setUrl] = useState('')
  const [cpuThreshold, setCpuThreshold] = useState(80)
  const [memoryThreshold, setMemoryThreshold] = useState(85)
  const [enabled, setEnabled] = useState(true)
  const [error, setError] = useState('')
  const isEdit = !!editingServer

  useEffect(() => {
    if (isOpen) {
      if (editingServer) {
        setName(editingServer.name)
        setUrl(editingServer.url)
        setCpuThreshold(editingServer.cpuThreshold ?? 80)
        setMemoryThreshold(editingServer.memoryThreshold ?? 85)
        setEnabled(editingServer.enabled ?? true)
      } else {
        setName(''); setUrl(''); setCpuThreshold(80); setMemoryThreshold(85); setEnabled(true)
      }
      setError('')
    }
  }, [isOpen, editingServer])

  if (!isOpen) return null

  const handleSubmit = (e) => {
    e.preventDefault()
    if (!name.trim()) { setError('请输入服务器名称'); return }
    if (!url.trim()) { setError('请输入服务器URL'); return }
    if (!isEdit && servers.some(s => s.url === url.trim())) { setError('该URL已存在'); return }

    onSave({
      id: editingServer?.id || `server-${Date.now()}`,
      name: name.trim(),
      url: url.trim().replace(/\/$/, ''),
      color: editingServer?.color || COLOR_PALETTE[servers.length % COLOR_PALETTE.length],
      cpuThreshold: parseInt(cpuThreshold) || 80,
      memoryThreshold: parseInt(memoryThreshold) || 85,
      enabled
    }, isEdit)
    onClose()
  }

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal-content" onClick={e => e.stopPropagation()}>
        <h3>{isEdit ? '编辑服务器' : '添加服务器'}</h3>
        <form onSubmit={handleSubmit}>
          <div className="form-group">
            <label>服务器名称</label>
            <input type="text" value={name} onChange={e => setName(e.target.value)} placeholder="例如：游戏服务器 3" />
          </div>
          <div className="form-group">
            <label>服务器 URL</label>
            <input type="text" value={url} onChange={e => setUrl(e.target.value)} placeholder="例如：http://192.168.1.100:8080" disabled={isEdit} className={isEdit ? 'disabled' : ''} />
          </div>

          <div className="form-section">
            <h4 className="form-section-title">告警阈值配置</h4>
            <div className="form-group">
              <div className="threshold-header">
                <label>CPU 告警阈值</label>
                <span className="threshold-value">{cpuThreshold}%</span>
              </div>
              <input type="range" min="30" max="100" value={cpuThreshold} onChange={e => setCpuThreshold(parseInt(e.target.value))} className="range-slider" />
              <div className="range-labels"><span>30%</span><span>100%</span></div>
            </div>
            <div className="form-group">
              <div className="threshold-header">
                <label>内存告警阈值</label>
                <span className="threshold-value">{memoryThreshold}%</span>
              </div>
              <input type="range" min="30" max="100" value={memoryThreshold} onChange={e => setMemoryThreshold(parseInt(e.target.value))} className="range-slider" />
              <div className="range-labels"><span>30%</span><span>100%</span></div>
            </div>
            <div className="form-group checkbox-group">
              <label className="checkbox-label">
                <input type="checkbox" checked={enabled} onChange={e => setEnabled(e.target.checked)} />
                <span>启用告警</span>
              </label>
            </div>
          </div>

          {error && <div className="form-error">{error}</div>}
          <div className="modal-actions">
            <button type="button" className="btn-secondary" onClick={onClose}>取消</button>
            <button type="submit" className="btn-primary">{isEdit ? '保存' : '添加'}</button>
          </div>
        </form>
      </div>
    </div>
  )
}

function SettingsModal({ isOpen, onClose, settings, onSave }) {
  const [browserNotifications, setBrowserNotifications] = useState(false)
  const [soundEnabled, setSoundEnabled] = useState(false)
  const [notificationPermission, setNotificationPermission] = useState('default')

  useEffect(() => {
    if (isOpen) {
      setBrowserNotifications(settings.browserNotifications ?? false)
      setSoundEnabled(settings.soundEnabled ?? false)
      if ('Notification' in window) setNotificationPermission(Notification.permission)
    }
  }, [isOpen, settings])

  if (!isOpen) return null

  const handleRequestPermission = async () => {
    const permission = await requestNotificationPermission()
    setNotificationPermission(permission)
  }

  const handleSave = () => {
    onSave({ browserNotifications, soundEnabled })
    onClose()
  }

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal-content" onClick={e => e.stopPropagation()}>
        <h3>全局设置</h3>
        <div className="form-section">
          <h4 className="form-section-title">通知方式</h4>
          <div className="form-group checkbox-group">
            <label className="checkbox-label">
              <input type="checkbox" checked={browserNotifications} onChange={e => setBrowserNotifications(e.target.checked)} disabled={notificationPermission === 'denied'} />
              <span>浏览器桌面通知</span>
            </label>
            <div className="setting-hint">
              {notificationPermission === 'granted' && <span className="permission-granted">✓ 已授权</span>}
              {notificationPermission === 'denied' && <span className="permission-denied">✗ 已拒绝（请在浏览器设置中启用）</span>}
              {notificationPermission === 'default' && (
                <button type="button" className="btn-permission" onClick={handleRequestPermission}>请求通知权限</button>
              )}
            </div>
          </div>
          <div className="form-group checkbox-group">
            <label className="checkbox-label">
              <input type="checkbox" checked={soundEnabled} onChange={e => setSoundEnabled(e.target.checked)} />
              <span>告警提示音</span>
            </label>
          </div>
        </div>
        <div className="modal-actions">
          <button type="button" className="btn-secondary" onClick={onClose}>取消</button>
          <button type="button" className="btn-primary" onClick={handleSave}>保存设置</button>
        </div>
      </div>
    </div>
  )
}

function App() {
  const [config, setConfig] = useState(loadConfig)
  const [serverData, setServerData] = useState({})
  const [alerts, setAlerts] = useState([])
  const [alertHistory, setAlertHistory] = useState(loadAlertHistory)
  const [metricsHistory, setMetricsHistory] = useState(loadMetricsHistory)
  const [showAddModal, setShowAddModal] = useState(false)
  const [editingServer, setEditingServer] = useState(null)
  const [showSettings, setShowSettings] = useState(false)
  const [showAlertPanel, setShowAlertPanel] = useState(false)
  const [showHistoryView, setShowHistoryView] = useState(false)
  const [showStorageManager, setShowStorageManager] = useState(false)
  const [lastPersistTime, setLastPersistTime] = useState(0)

  const dataRef = useRef({})
  const lastAlertTimeRef = useRef({})
  const alertsRef = useRef([])
  const metricsHistoryRef = useRef(metricsHistory)

  useEffect(() => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(config))
  }, [config])

  useEffect(() => {
    localStorage.setItem(ALERT_HISTORY_KEY, JSON.stringify(alertHistory))
  }, [alertHistory])

  useEffect(() => {
    alertsRef.current = alerts
  }, [alerts])

  useEffect(() => {
    metricsHistoryRef.current = metricsHistory
    saveMetricsHistory(metricsHistory)
  }, [metricsHistory])

  useEffect(() => {
    const initialData = {}
    config.servers.forEach(server => {
      initialData[server.id] = {
        cpu: null, memory: null, cpuHistory: [], memoryHistory: [], labels: [], status: 'connecting'
      }
    })
    setServerData(initialData)
    dataRef.current = initialData
  }, [config.servers.map(s => s.id).join(',')])

  const addAlertToHistory = useCallback((alert) => {
    setAlertHistory(prev => [...prev, { ...alert, time: getFullDateTime() }].slice(-100))
  }, [])

  const persistToHistory = useCallback(() => {
    const now = Date.now()
    if (now - lastPersistTime < HISTORY_PERSIST_INTERVAL / 2) return

    const newHistory = { ...metricsHistoryRef.current }

    config.servers.forEach(server => {
      const current = dataRef.current[server.id]
      if (!current || current.cpu === null) return

      if (!newHistory[server.id]) {
        newHistory[server.id] = createEmptyHistory()
      }

      newHistory[server.id].raw.push({
        timestamp: now,
        cpu: current.cpu,
        memory: current.memory,
        status: current.status
      })
    })

    const result = runDownsampling(newHistory)
    if (result.changed || Object.keys(newHistory).length > 0) {
      setMetricsHistory(result.history)
    }

    setLastPersistTime(now)
  }, [config.servers, lastPersistTime])

  const checkAndTriggerAlert = useCallback((server, type, value, threshold) => {
    const alertKey = `${server.id}-${type}`
    const now = Date.now()
    const lastTime = lastAlertTimeRef.current[alertKey] || 0
    const existingAlert = alertsRef.current.find(a => a.serverId === server.id && a.type === type && a.active)

    if (value >= threshold) {
      if (!existingAlert && now - lastTime > ALERT_COOLDOWN) {
        const newAlert = {
          id: `alert-${now}`,
          serverId: server.id,
          serverName: server.name,
          type,
          message: `${type === 'cpu' ? 'CPU' : '内存'}使用率 ${value.toFixed(1)}% 超过阈值 ${threshold}%`,
          time: getFullDateTime(),
          active: true,
          value,
          threshold
        }

        setAlerts(prev => [...prev, newAlert])
        addAlertToHistory(newAlert)
        lastAlertTimeRef.current[alertKey] = now

        if (config.globalSettings.browserNotifications) {
          sendBrowserNotification(`⚠️ ${server.name} 告警`, newAlert.message)
        }
        if (config.globalSettings.soundEnabled) {
          playAlertSound()
        }
      }
    } else if (existingAlert && value < threshold * 0.95) {
      setAlerts(prev => prev.map(a =>
        a.id === existingAlert.id ? { ...a, active: false, recoveredTime: getFullDateTime() } : a
      ))
      addAlertToHistory({
        ...existingAlert,
        message: `${type === 'cpu' ? 'CPU' : '内存'}使用率已恢复至 ${value.toFixed(1)}%`,
        active: false
      })
    }
  }, [config.globalSettings, addAlertToHistory])

  useEffect(() => {
    let persistCounter = 0

    const fetchAllMetrics = async () => {
      const now = getTimeLabel()
      persistCounter++

      config.servers.forEach(server => {
        const current = dataRef.current[server.id] || {
          cpu: null, memory: null, cpuHistory: [], memoryHistory: [], labels: [], status: 'connecting'
        }

        fetch(`${server.url}/metrics`, { signal: AbortSignal.timeout(5000) })
          .then(response => {
            if (!response.ok) throw new Error(`HTTP ${response.status}`)
            return response.text()
          })
          .then(text => {
            const { cpu, memory } = parseMetrics(text)
            if (cpu === null || memory === null) throw new Error('无法解析指标')

            const newLabels = [...current.labels, now].slice(-MAX_DATA_POINTS)
            const newCpu = [...current.cpuHistory, cpu].slice(-MAX_DATA_POINTS)
            const newMemory = [...current.memoryHistory, memory].slice(-MAX_DATA_POINTS)

            const updated = {
              cpu, memory, cpuHistory: newCpu, memoryHistory: newMemory, labels: newLabels, status: 'online'
            }
            dataRef.current[server.id] = updated
            setServerData(prev => ({ ...prev, [server.id]: updated }))

            if (server.enabled) {
              checkAndTriggerAlert(server, 'cpu', cpu, server.cpuThreshold)
              checkAndTriggerAlert(server, 'memory', memory, server.memoryThreshold)
            }
          })
          .catch(() => {
            const newLabels = [...current.labels, now].slice(-MAX_DATA_POINTS)
            const newCpu = [...current.cpuHistory, null].slice(-MAX_DATA_POINTS)
            const newMemory = [...current.memoryHistory, null].slice(-MAX_DATA_POINTS)

            const updated = {
              ...current, labels: newLabels, cpuHistory: newCpu, memoryHistory: newMemory, status: 'offline'
            }
            dataRef.current[server.id] = updated
            setServerData(prev => ({ ...prev, [server.id]: updated }))
          })
      })

      if (persistCounter >= Math.ceil(HISTORY_PERSIST_INTERVAL / REFRESH_INTERVAL)) {
        persistToHistory()
        persistCounter = 0
      }
    }

    fetchAllMetrics()
    const interval = setInterval(fetchAllMetrics, REFRESH_INTERVAL)

    const persistInterval = setInterval(persistToHistory, HISTORY_PERSIST_INTERVAL)

    return () => {
      clearInterval(interval)
      clearInterval(persistInterval)
    }
  }, [config.servers, checkAndTriggerAlert, persistToHistory])

  const handleAddServer = (newServer) => {
    setConfig(prev => ({ ...prev, servers: [...prev.servers, newServer] }))
  }

  const handleEditServer = (updatedServer) => {
    setConfig(prev => ({
      ...prev,
      servers: prev.servers.map(s => s.id === updatedServer.id ? updatedServer : s)
    }))
  }

  const handleRemoveServer = (id) => {
    setConfig(prev => ({ ...prev, servers: prev.servers.filter(s => s.id !== id) }))
    setServerData(prev => {
      const next = { ...prev }
      delete next[id]
      return next
    })
    setAlerts(prev => prev.filter(a => a.serverId !== id))
    setMetricsHistory(prev => {
      const next = { ...prev }
      delete next[id]
      return next
    })
  }

  const handleConfigure = (server) => {
    setEditingServer(server)
    setShowAddModal(true)
  }

  const handleSaveServer = (serverData, isEdit) => {
    if (isEdit) handleEditServer(serverData)
    else handleAddServer(serverData)
    setEditingServer(null)
  }

  const handleDismissAlert = (alertId) => {
    setAlerts(prev => prev.map(a => a.id === alertId ? { ...a, active: false } : a))
  }

  const handleDismissAll = () => {
    setAlerts(prev => prev.map(a => ({ ...a, active: false })))
  }

  const handleClearHistory = () => {
    setAlertHistory([])
  }

  const handleSaveSettings = (settings) => {
    setConfig(prev => ({ ...prev, globalSettings: { ...prev.globalSettings, ...settings } }))
  }

  const handleClearAllMetrics = () => {
    if (confirm('确定要清空所有历史数据吗？此操作不可撤销！')) {
      setMetricsHistory({})
      setShowStorageManager(false)
    }
  }

  const handleClearOlderThan = (days) => {
    if (confirm(`确定要清理 ${days} 天前的所有数据吗？`)) {
      const cutoff = Date.now() - days * 24 * 60 * 60 * 1000
      setMetricsHistory(prev => {
        const result = {}
        for (const [serverId, history] of Object.entries(prev)) {
          result[serverId] = {
            raw: history.raw.filter(d => d.timestamp >= cutoff),
            '5min': history['5min'].filter(d => d.timestamp >= cutoff),
            '15min': history['15min'].filter(d => d.timestamp >= cutoff),
            '1hour': history['1hour'].filter(d => d.timestamp >= cutoff),
            daily: history.daily.filter(d => d.timestamp >= cutoff),
            lastDownsample: Date.now()
          }
        }
        return result
      })
    }
  }

  const onlineCount = Object.values(serverData).filter(d => d.status === 'online').length
  const activeAlertCount = alerts.filter(a => a.active).length

  const getAggregateChart = () => {
    if (config.servers.length === 0) return null

    const allLabels = serverData[config.servers[0]?.id]?.labels || []
    const datasets = config.servers.map(server => {
      const data = serverData[server.id] || {}
      return {
        label: `${server.name} - CPU`,
        data: data.cpuHistory || [],
        borderColor: server.color,
        backgroundColor: server.color + '15',
        borderWidth: 2, tension: 0.35, fill: true, pointRadius: 1.5, pointHoverRadius: 4
      }
    })

    return {
      labels: allLabels, datasets,
      options: {
        responsive: true, maintainAspectRatio: false,
        interaction: { mode: 'index', intersect: false },
        plugins: {
          legend: { position: 'top', labels: { color: '#e5e7eb', font: { size: 12 }, padding: 15, boxWidth: 12 } },
          title: { display: true, text: '多服务器 CPU 使用率对比', color: '#f9fafb', font: { size: 16, weight: 'bold' }, padding: { top: 5, bottom: 15 } }
        },
        scales: {
          x: { grid: { color: 'rgba(75, 85, 99, 0.2)' }, ticks: { color: '#9ca3af', maxRotation: 45, minRotation: 45 } },
          y: { min: 0, max: 100, grid: { color: 'rgba(75, 85, 99, 0.2)' }, ticks: { color: '#9ca3af', callback: (value) => `${value}%` }, title: { display: true, text: 'CPU 使用率 (%)', color: '#9ca3af' } }
        }
      }
    }
  }

  const aggregateChart = getAggregateChart()

  return (
    <div className="app-container">
      <header className="dashboard-header">
        <div className="header-row">
          <div>
            <h1 className="dashboard-title">
              <span className="icon">🎮</span>
              游戏服务器状态监控
            </h1>
            <p className="dashboard-subtitle">统一监控多台游戏服务器资源使用情况 · 智能降采样 · 90天归档</p>
          </div>
          <div className="header-actions">
            <button className="btn-history" onClick={() => setShowHistoryView(true)} title="历史数据查询">
              <span>📊</span> 历史数据
            </button>
            <AlertBadge alerts={alerts} onClick={() => setShowAlertPanel(true)} />
            <button className="btn-settings" onClick={() => setShowSettings(true)} title="全局设置">⚙️</button>
            <button className="btn-add-server" onClick={() => { setEditingServer(null); setShowAddModal(true); }}>
              <span className="btn-icon">+</span>
              添加服务器
            </button>
          </div>
        </div>

        <div className="header-stats">
          <div className="header-stat">
            <span className="header-stat-value">{config.servers.length}</span>
            <span className="header-stat-label">总服务器</span>
          </div>
          <div className="header-stat">
            <span className="header-stat-value" style={{ color: '#22c55e' }}>{onlineCount}</span>
            <span className="header-stat-label">在线</span>
          </div>
          <div className="header-stat">
            <span className="header-stat-value" style={{ color: '#ef4444' }}>
              {config.servers.length - onlineCount}
            </span>
            <span className="header-stat-label">离线</span>
          </div>
          <div className="header-stat">
            <span className="header-stat-value" style={{ color: activeAlertCount > 0 ? '#f59e0b' : '#6b7280' }}>
              {activeAlertCount}
            </span>
            <span className="header-stat-label">活跃告警</span>
          </div>
        </div>
      </header>

      {activeAlertCount > 0 && (
        <div className="global-alert-bar">
          <span className="global-alert-icon">⚠️</span>
          <span>当前有 <strong>{activeAlertCount}</strong> 条活跃告警，请及时处理</span>
          <button className="btn-view-alerts" onClick={() => setShowAlertPanel(true)}>查看</button>
        </div>
      )}

      {aggregateChart && config.servers.length > 1 && (
        <div className="chart-container aggregate-chart">
          <div className="chart-wrapper">
            <Line data={aggregateChart} options={aggregateChart.options} />
          </div>
        </div>
      )}

      {config.servers.length === 0 ? (
        <div className="empty-state">
          <div className="empty-icon">📡</div>
          <h3>暂无监控服务器</h3>
          <p>点击右上角「添加服务器」按钮开始监控</p>
        </div>
      ) : (
        <div className="servers-grid">
          {config.servers.map(server => (
            <ServerCard
              key={server.id}
              server={server}
              data={serverData[server.id] || {
                cpu: null, memory: null, cpuHistory: [], memoryHistory: [], labels: [], status: 'connecting'
              }}
              alerts={alerts}
              onRemove={handleRemoveServer}
              onConfigure={handleConfigure}
            />
          ))}
        </div>
      )}

      <footer className="dashboard-footer">
        <p>
          数据刷新间隔: 10 秒 | 原始数据保留 1 天 → 5分钟聚合 3 天 → 15分钟聚合 7 天 → 1小时聚合 30 天 → 每日归档 90 天
        </p>
      </footer>

      <ServerModal
        isOpen={showAddModal}
        onClose={() => { setShowAddModal(false); setEditingServer(null); }}
        onSave={handleSaveServer}
        servers={config.servers}
        editingServer={editingServer}
      />

      <SettingsModal
        isOpen={showSettings}
        onClose={() => setShowSettings(false)}
        settings={config.globalSettings}
        onSave={handleSaveSettings}
      />

      <AlertPanel
        alerts={alerts}
        alertHistory={alertHistory}
        onDismiss={handleDismissAlert}
        onDismissAll={handleDismissAll}
        isOpen={showAlertPanel}
        onToggle={() => setShowAlertPanel(!showAlertPanel)}
        onClearHistory={handleClearHistory}
      />

      <HistoryView
        metricsHistory={metricsHistory}
        servers={config.servers}
        onClose={() => setShowHistoryView(false)}
        onOpenStorage={() => { setShowHistoryView(false); setShowStorageManager(true); }}
      />

      {showStorageManager && (
        <StorageStatsPanel
          history={metricsHistory}
          onClose={() => setShowStorageManager(false)}
          onClearAll={handleClearAllMetrics}
          onClearOlder={handleClearOlderThan}
        />
      )}
    </div>
  )
}

export default App
