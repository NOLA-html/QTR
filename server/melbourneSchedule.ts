export interface MelbourneDateParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
  dateKey: string; // YYYY-MM-DD in Australia/Melbourne
  timeLabel: string; // HH:MM
}

export interface DailyMonitorScheduleConfig {
  enabled: boolean;
  hourMelbourne: number; // 0-23, default 6
  minuteMelbourne: number; // 0-59, default 0
}

export const DEFAULT_MELBOURNE_SCHEDULE: DailyMonitorScheduleConfig = {
  enabled: true,
  hourMelbourne: 6,
  minuteMelbourne: 0
};

export function getMelbourneDateParts(date: Date = new Date()): MelbourneDateParts {
  const formatter = new Intl.DateTimeFormat('en-AU', {
    timeZone: 'Australia/Melbourne',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false
  });
  const parts = formatter.formatToParts(date);
  const pick = (type: Intl.DateTimeFormatPartTypes) =>
    Number(parts.find((p) => p.type === type)?.value || '0');

  const year = pick('year');
  const month = pick('month');
  const day = pick('day');
  let hour = pick('hour');
  if (hour === 24) hour = 0;
  const minute = pick('minute');
  const second = pick('second');

  const pad = (n: number) => String(n).padStart(2, '0');
  const dateKey = `${year}-${pad(month)}-${pad(day)}`;
  const timeLabel = `${pad(hour)}:${pad(minute)}`;

  return {
    year,
    month,
    day,
    hour,
    minute,
    second,
    dateKey,
    timeLabel
  };
}

export function isDailyMelbourneCheckDue(
  config: DailyMonitorScheduleConfig,
  completedMelbourneDates: Set<string> | string[],
  now: Date = new Date()
): { due: boolean; melbourneDateKey: string; reason: string } {
  const parts = getMelbourneDateParts(now);
  const completedSet = Array.isArray(completedMelbourneDates)
    ? new Set(completedMelbourneDates)
    : completedMelbourneDates;

  if (!config.enabled) {
    return {
      due: false,
      melbourneDateKey: parts.dateKey,
      reason: 'Daily Centre Com monitor schedule is paused by administrator.'
    };
  }

  if (completedSet.has(parts.dateKey)) {
    return {
      due: false,
      melbourneDateKey: parts.dateKey,
      reason: `Daily check already completed for ${parts.dateKey} (Australia/Melbourne).`
    };
  }

  const nowMinutes = parts.hour * 60 + parts.minute;
  const scheduledMinutes = config.hourMelbourne * 60 + config.minuteMelbourne;

  if (nowMinutes < scheduledMinutes) {
    return {
      due: false,
      melbourneDateKey: parts.dateKey,
      reason: `Waiting for scheduled Melbourne time ${String(config.hourMelbourne).padStart(2, '0')}:${String(config.minuteMelbourne).padStart(2, '0')} (currently ${parts.timeLabel}).`
    };
  }

  return {
    due: true,
    melbourneDateKey: parts.dateKey,
    reason: `Daily check is due for ${parts.dateKey} (${parts.timeLabel} >= ${String(config.hourMelbourne).padStart(2, '0')}:${String(config.minuteMelbourne).padStart(2, '0')} Australia/Melbourne).`
  };
}

export function getNextScheduledMelbourneRunIso(
  config: DailyMonitorScheduleConfig,
  now: Date = new Date()
): string {
  const targetMinutes = config.hourMelbourne * 60 + config.minuteMelbourne;
  // Walk forward in 15-minute increments up to 48 hours to find the exact UTC instant matching Australia/Melbourne target HH:MM cleanly across DST transitions.
  const baseMs = Math.ceil(now.getTime() / 60000) * 60000;
  for (let offsetMin = 1; offsetMin <= 48 * 60; offsetMin++) {
    const candidate = new Date(baseMs + offsetMin * 60000);
    const parts = getMelbourneDateParts(candidate);
    if (parts.hour * 60 + parts.minute === targetMinutes) {
      return candidate.toISOString();
    }
  }
  return new Date(baseMs + 24 * 3600 * 1000).toISOString();
}
