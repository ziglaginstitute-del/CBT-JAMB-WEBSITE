import { getCandidates, updateCandidate } from './storage';

const EXAM_CENTRES_KEY = 'prepcbt_exam_centres';

export const getExamCentres = () => {
  try {
    const raw = localStorage.getItem(EXAM_CENTRES_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
};

export const saveExamCentres = (centres) => {
  try {
    localStorage.setItem(EXAM_CENTRES_KEY, JSON.stringify(centres));
  } catch {
    // Ignore storage errors
  }
};

export const addExamCentre = ({ name, code = '', capacity = 50, supervisor = '', location = '' }) => {
  const centres = getExamCentres();
  const newCentre = {
    id: `ctr-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    name: name.trim(),
    code: code.trim() || `CTR-${String(centres.length + 1).padStart(2, '0')}`,
    capacity: Math.max(1, Number(capacity) || 50),
    supervisor: supervisor.trim(),
    location: location.trim(),
    createdAt: new Date().toISOString()
  };
  const updated = [newCentre, ...centres];
  saveExamCentres(updated);
  return newCentre;
};

export const deleteExamCentre = (centreId) => {
  const updated = getExamCentres().filter((c) => c.id !== centreId);
  saveExamCentres(updated);
  return updated;
};

export const allocateSeatsForCentre = (centre, candidateIds = []) => {
  if (!centre || !Array.isArray(candidateIds) || candidateIds.length === 0) return 0;
  const allCandidates = getCandidates();
  const existingInCentre = allCandidates.filter((c) => c.center === centre.name);
  let nextSeatNum = existingInCentre.length + 1;
  let assignedCount = 0;

  candidateIds.forEach((cid) => {
    if (nextSeatNum > centre.capacity) return;
    const seatLabel = `PC-${String(nextSeatNum).padStart(3, '0')}`;
    const updated = updateCandidate(cid, {
      center: centre.name,
      centreId: centre.id,
      seatNumber: seatLabel
    });
    if (updated) {
      assignedCount++;
      nextSeatNum++;
    }
  });
  return assignedCount;
};

export const markCandidateAttendance = (candidateId, attendanceStatus) => {
  return updateCandidate(candidateId, {
    attendanceStatus,
    attendanceUpdatedAt: new Date().toISOString()
  });
};
