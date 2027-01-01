export interface AnomalyReport {
  status: 'NORMAL' | 'ANOMALY_DETECTED' | 'INSUFFICIENT_HISTORY';
  anomalies: string[];
  baselineAvgRecords?: number;
}

export function detectHistoricalAnomalies(
  currentRecordCount: number,
  historicalRecordCounts: number[],
  dropThresholdRatio = 0.5
): AnomalyReport {
  if (historicalRecordCounts.length < 3) {
    return {
      status: 'INSUFFICIENT_HISTORY',
      anomalies: [],
    };
  }

  const avg = historicalRecordCounts.reduce((a, b) => a + b, 0) / historicalRecordCounts.length;
  const anomalies: string[] = [];

  if (avg > 0 && currentRecordCount < avg * dropThresholdRatio) {
    anomalies.push(
      `Record count dropped to ${currentRecordCount} (baseline avg: ${Math.round(avg)}).`
    );
  }

  return {
    status: anomalies.length > 0 ? 'ANOMALY_DETECTED' : 'NORMAL',
    anomalies,
    baselineAvgRecords: Math.round(avg),
  };
}
