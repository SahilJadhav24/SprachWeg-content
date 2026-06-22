#!/usr/bin/env node
/**
 * SprachWeg content validator — zero-dependency, runs with plain Node.
 *
 * Why no ajv/JSON-Schema library: this repo ships content over GitHub Pages with
 * zero infra cost, and we don't want CI or local validation to depend on npm
 * registry access. The shape rules below are kept in sync by hand with
 * schema/*.schema.json (which remain the canonical, human-readable spec).
 *
 * Usage: node scripts/validate.js
 * Exit code 0 = all checks passed. Non-zero = at least one error (see printed report).
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const errors = [];
const warnings = [];

function fail(msg) { errors.push(msg); }
function warn(msg) { warnings.push(msg); }

function readJson(relPath) {
  const full = path.join(ROOT, relPath);
  if (!fs.existsSync(full)) {
    fail(`${relPath}: file not found`);
    return null;
  }
  try {
    return JSON.parse(fs.readFileSync(full, 'utf8'));
  } catch (e) {
    fail(`${relPath}: invalid JSON — ${e.message}`);
    return null;
  }
}

// ---------------------------------------------------------------------------
// Exercise payload shape checks (mirrors schema/exercise-types.schema.json)
// ---------------------------------------------------------------------------

const EXERCISE_TYPES = [
  'multiple_choice', 'tap_to_build', 'fill_in_blank', 'match_pairs',
  'listen_and_select', 'listen_and_type', 'reading_comprehension'
];

const QUIZ_ALLOWED_TYPES = ['multiple_choice', 'tap_to_build', 'fill_in_blank', 'listen_and_select'];

function checkPayload(ctx, type, payload) {
  if (!payload || typeof payload !== 'object') {
    fail(`${ctx}: missing/invalid payload`);
    return;
  }
  switch (type) {
    case 'multiple_choice': {
      requireFields(ctx, payload, ['promptEn', 'options', 'correctIndex']);
      checkOptions(ctx, payload, 2, 5);
      break;
    }
    case 'tap_to_build': {
      requireFields(ctx, payload, ['promptEn', 'tokens', 'correctOrder']);
      if (Array.isArray(payload.tokens) && Array.isArray(payload.correctOrder)) {
        if (payload.correctOrder.length !== payload.tokens.length) {
          fail(`${ctx}: correctOrder length (${payload.correctOrder.length}) does not match tokens length (${payload.tokens.length})`);
        }
        const sorted = [...payload.correctOrder].sort((a, b) => a - b);
        const expected = payload.tokens.map((_, i) => i);
        if (JSON.stringify(sorted) !== JSON.stringify(expected)) {
          fail(`${ctx}: correctOrder is not a permutation of token indices [0..${payload.tokens.length - 1}]`);
        }
      }
      break;
    }
    case 'fill_in_blank': {
      requireFields(ctx, payload, ['sentenceDe', 'correctAnswers']);
      if (typeof payload.sentenceDe === 'string' && !payload.sentenceDe.includes('___')) {
        fail(`${ctx}: fill_in_blank sentenceDe must contain a '___' blank marker`);
      }
      if (Array.isArray(payload.correctAnswers) && payload.correctAnswers.length === 0) {
        fail(`${ctx}: correctAnswers must have at least 1 entry`);
      }
      break;
    }
    case 'match_pairs': {
      requireFields(ctx, payload, ['pairs']);
      if (Array.isArray(payload.pairs)) {
        if (payload.pairs.length > 5) fail(`${ctx}: match_pairs has ${payload.pairs.length} pairs — max 5 allowed`);
        if (payload.pairs.length < 2) fail(`${ctx}: match_pairs has fewer than 2 pairs`);
        payload.pairs.forEach((p, i) => {
          if (!p.left || !p.right) fail(`${ctx}: pair[${i}] missing left/right`);
        });
      }
      break;
    }
    case 'listen_and_select': {
      requireFields(ctx, payload, ['ttsText', 'options', 'correctIndex']);
      checkOptions(ctx, payload, 2, 5);
      break;
    }
    case 'listen_and_type': {
      requireFields(ctx, payload, ['ttsText', 'correctAnswers', 'allowSlowReplay']);
      if (payload.allowSlowReplay !== true) {
        fail(`${ctx}: listen_and_type.allowSlowReplay must be exactly true (engine rule: one slow replay allowed)`);
      }
      if (Array.isArray(payload.correctAnswers) && payload.correctAnswers.length === 0) {
        fail(`${ctx}: correctAnswers must have at least 1 entry`);
      }
      break;
    }
    case 'reading_comprehension': {
      requireFields(ctx, payload, ['passageDe', 'wordCount', 'questions']);
      if (typeof payload.wordCount === 'number' && (payload.wordCount < 40 || payload.wordCount > 80)) {
        fail(`${ctx}: reading_comprehension wordCount (${payload.wordCount}) outside the 40-80 A1 range`);
      }
      if (typeof payload.passageDe === 'string') {
        // Filter out tokens that are pure punctuation (e.g. the em-dashes used for
        // dialogue turns) so the count reflects actual words, not dialogue markup.
        const actualWords = payload.passageDe.trim().split(/\s+/)
          .filter(t => /[a-zA-ZäöüßÄÖÜ]/.test(t)).length;
        if (Math.abs(actualWords - payload.wordCount) > 5) {
          warn(`${ctx}: declared wordCount (${payload.wordCount}) differs from actual word count (${actualWords}) by more than 5`);
        }
      }
      if (Array.isArray(payload.questions) && payload.questions.length === 0) {
        fail(`${ctx}: reading_comprehension must have at least 1 question`);
      }
      break;
    }
    default:
      fail(`${ctx}: unknown exercise type "${type}"`);
  }
}

function requireFields(ctx, obj, fields) {
  fields.forEach(f => {
    if (!(f in obj)) fail(`${ctx}: payload missing required field "${f}"`);
  });
}

function checkOptions(ctx, payload, min, max) {
  if (Array.isArray(payload.options)) {
    if (payload.options.length < min || payload.options.length > max) {
      fail(`${ctx}: options length ${payload.options.length} outside [${min}, ${max}]`);
    }
    if (typeof payload.correctIndex === 'number' &&
        (payload.correctIndex < 0 || payload.correctIndex >= payload.options.length)) {
      fail(`${ctx}: correctIndex ${payload.correctIndex} out of bounds for ${payload.options.length} options`);
    }
  }
}

// ---------------------------------------------------------------------------
// Unit file validation
// ---------------------------------------------------------------------------

function validateUnitFile(relPath, vocabIds, grammarIds) {
  const data = readJson(relPath);
  if (!data) return;

  const { unit, lessons, unitQuiz } = data;
  if (!unit) { fail(`${relPath}: missing "unit"`); return; }
  if (!Array.isArray(lessons)) { fail(`${relPath}: missing "lessons" array`); return; }

  // --- unit ---
  ['id', 'level', 'order', 'title', 'description', 'grammarFocus', 'vocabFocus', 'totalLessons'].forEach(f => {
    if (!(f in unit)) fail(`${relPath} unit: missing field "${f}"`);
  });
  if (!/^unit_\d{2}$/.test(unit.id || '')) fail(`${relPath} unit.id "${unit.id}" does not match unit_NN`);
  if (unit.totalLessons !== 5) fail(`${relPath} unit.totalLessons must be 5 (locked lesson architecture), got ${unit.totalLessons}`);
  if (lessons.length !== 5) fail(`${relPath}: expected exactly 5 lessons, found ${lessons.length}`);

  const EXPECTED_LESSON_TYPES = ['Vocabulary', 'Grammar A', 'Grammar B', 'Skills', 'Production + Review'];
  const seenOrders = new Set();
  let readingComprehensionCount = 0;

  lessons.forEach((lesson, li) => {
    const lctx = `${relPath} lesson[${li}] (${lesson.id})`;
    ['id', 'unitId', 'order', 'title', 'type', 'xpReward', 'exercises'].forEach(f => {
      if (!(f in lesson)) fail(`${lctx}: missing field "${f}"`);
    });
    if (lesson.unitId !== unit.id) fail(`${lctx}: unitId "${lesson.unitId}" does not match parent unit.id "${unit.id}"`);
    if (!/^unit\d{2}_lesson_\d{2}$/.test(lesson.id || '')) fail(`${lctx}: id does not match unitNN_lesson_NN`);
    if (seenOrders.has(lesson.order)) fail(`${lctx}: duplicate lesson order ${lesson.order}`);
    seenOrders.add(lesson.order);
    if (EXPECTED_LESSON_TYPES[lesson.order - 1] && lesson.type !== EXPECTED_LESSON_TYPES[lesson.order - 1]) {
      fail(`${lctx}: lesson order ${lesson.order} should have type "${EXPECTED_LESSON_TYPES[lesson.order - 1]}", got "${lesson.type}"`);
    }
    if (lesson.order === 5 && !lesson.unitQuizXp) {
      warn(`${lctx}: order-5 lesson missing unitQuizXp (+50 per locked XP table)`);
    }
    (lesson.grammarRuleRefs || []).forEach(gid => {
      if (!grammarIds.has(gid)) fail(`${lctx}: grammarRuleRefs references unknown grammar id "${gid}"`);
    });

    if (!Array.isArray(lesson.exercises) || lesson.exercises.length === 0) {
      fail(`${lctx}: exercises must be a non-empty array`);
      return;
    }

    const exOrders = new Set();
    lesson.exercises.forEach((ex, ei) => {
      const ctx = `${lctx} ex[${ei}] (${ex.id})`;
      ['id', 'lessonId', 'order', 'phase', 'type', 'payload', 'tags'].forEach(f => {
        if (!(f in ex)) fail(`${ctx}: missing field "${f}"`);
      });
      if (ex.lessonId !== lesson.id) fail(`${ctx}: lessonId "${ex.lessonId}" does not match parent lesson.id "${lesson.id}"`);
      if (!/^unit\d{2}_lesson_\d{2}_ex_\d{2}$/.test(ex.id || '')) fail(`${ctx}: id does not match unitNN_lesson_NN_ex_NN`);
      if (exOrders.has(ex.order)) fail(`${ctx}: duplicate exercise order ${ex.order} within lesson`);
      exOrders.add(ex.order);
      if (!['Activate', 'Present', 'Practice', 'Produce'].includes(ex.phase)) {
        fail(`${ctx}: invalid phase "${ex.phase}"`);
      }
      if (!EXERCISE_TYPES.includes(ex.type)) {
        fail(`${ctx}: invalid exercise type "${ex.type}"`);
      } else {
        checkPayload(ctx, ex.type, ex.payload);
      }

      // --- placement rules ---
      if (ex.type === 'match_pairs' && ex.phase !== 'Present') {
        fail(`${ctx}: match_pairs RULE violation — must be in Present phase, found "${ex.phase}"`);
      }
      if ((ex.type === 'fill_in_blank') && (ex.phase === 'Activate' || ex.phase === 'Present')) {
        fail(`${ctx}: fill_in_blank RULE violation — must not be first exposure (Activate/Present), found "${ex.phase}"`);
      }
      if (ex.type === 'listen_and_type' && ex.phase !== 'Produce') {
        fail(`${ctx}: listen_and_type RULE violation — must be Produce-phase only, found "${ex.phase}"`);
      }
      if (ex.type === 'reading_comprehension') {
        readingComprehensionCount += 1;
        if (lesson.order !== 4) {
          warn(`${ctx}: reading_comprehension found outside Lesson 4 (Skills) — spec places it there`);
        }
      }

      // --- vocabRefs cross-reference ---
      const vocabRefs = (ex.payload && (ex.payload.vocabRefs ||
        (ex.payload.pairs ? ex.payload.pairs.map(p => p.vocabRef).filter(Boolean) : []))) || [];
      vocabRefs.forEach(vid => {
        if (!vocabIds.has(vid)) fail(`${ctx}: vocabRef "${vid}" not found in vocabulary files`);
      });
    });
  });

  if (readingComprehensionCount > 1) {
    fail(`${relPath}: reading_comprehension RULE violation — appears ${readingComprehensionCount} times in the unit, must appear at most once`);
  }

  // --- unit quiz ---
  if (!unitQuiz) {
    fail(`${relPath}: missing "unitQuiz"`);
  } else {
    ['id', 'unitId', 'passThreshold', 'items'].forEach(f => {
      if (!(f in unitQuiz)) fail(`${relPath} unitQuiz: missing field "${f}"`);
    });
    if (unitQuiz.unitId !== unit.id) fail(`${relPath} unitQuiz.unitId does not match unit.id`);
    if (unitQuiz.passThreshold !== 0.7) fail(`${relPath} unitQuiz.passThreshold must be 0.7 (locked gate policy), got ${unitQuiz.passThreshold}`);
    if (!Array.isArray(unitQuiz.items) || unitQuiz.items.length < 12 || unitQuiz.items.length > 15) {
      fail(`${relPath} unitQuiz.items must have 12-15 items, found ${unitQuiz.items ? unitQuiz.items.length : 0}`);
    } else {
      unitQuiz.items.forEach((item, ii) => {
        const ctx = `${relPath} unitQuiz item[${ii}] (${item.id})`;
        ['id', 'order', 'type', 'payload', 'objectiveTag'].forEach(f => {
          if (!(f in item)) fail(`${ctx}: missing field "${f}"`);
        });
        if (!QUIZ_ALLOWED_TYPES.includes(item.type)) {
          fail(`${ctx}: type "${item.type}" not allowed in unit quiz (only ${QUIZ_ALLOWED_TYPES.join(', ')})`);
        } else {
          checkPayload(ctx, item.type, item.payload);
        }
        const vocabRefs = (item.payload && (item.payload.vocabRefs || [])) || [];
        vocabRefs.forEach(vid => {
          if (!vocabIds.has(vid)) fail(`${ctx}: vocabRef "${vid}" not found in vocabulary files`);
        });
      });
    }
  }
}

// ---------------------------------------------------------------------------
// Cross-unit i+1 / forward-reference check (SW-BUG-011)
//
// Walks every exercise + unitQuiz item across all units in true curriculum
// order (unit.order, then lesson.order, then exercise.order; each unit's
// unitQuiz appended after its own Lesson 5) and flags any vocabRef whose
// FIRST-EVER appearance in that stream is a Produce-phase exercise or a
// unitQuiz item — i.e. a word tested for recall/cold-quizzed before any
// Activate/Present/Practice exposure exists for it anywhere. Items flagged
// `fixedPhrase: true` (lesson-rules.md §5 convention) are exempt — that's a
// deliberate authoring call, not a gap.
// ---------------------------------------------------------------------------

function checkForwardReferences(units, vocabItemsById) {
  const sorted = [...units].sort((a, b) => (a.data.unit.order || 0) - (b.data.unit.order || 0));
  const firstSeen = new Map(); // vocabId -> { ctx, isCold }

  function record(vid, ctx, isTeachingPhase) {
    if (firstSeen.has(vid)) return;
    firstSeen.set(vid, { ctx, isCold: !isTeachingPhase });
  }

  function vocabRefsOf(payload) {
    if (!payload) return [];
    if (Array.isArray(payload.vocabRefs)) return payload.vocabRefs;
    if (Array.isArray(payload.pairs)) return payload.pairs.map(p => p.vocabRef).filter(Boolean);
    return [];
  }

  sorted.forEach(({ relPath, data }) => {
    const lessons = [...(data.lessons || [])].sort((a, b) => a.order - b.order);
    lessons.forEach(lesson => {
      const exercises = [...(lesson.exercises || [])].sort((a, b) => a.order - b.order);
      exercises.forEach(ex => {
        const isTeachingPhase = ex.phase === 'Activate' || ex.phase === 'Present' || ex.phase === 'Practice';
        vocabRefsOf(ex.payload).forEach(vid => record(vid, `${relPath} ${ex.id} (phase ${ex.phase})`, isTeachingPhase));
      });
    });
    if (data.unitQuiz && Array.isArray(data.unitQuiz.items)) {
      const items = [...data.unitQuiz.items].sort((a, b) => a.order - b.order);
      items.forEach(item => {
        vocabRefsOf(item.payload).forEach(vid => record(vid, `${relPath} unitQuiz ${item.id}`, false));
      });
    }
  });

  firstSeen.forEach(({ ctx, isCold }, vid) => {
    if (!isCold) return;
    const vocabItem = vocabItemsById.get(vid);
    if (vocabItem && vocabItem.fixedPhrase === true) return;
    fail(`forward-reference: vocabRef "${vid}" first appears at ${ctx} — no prior Activate/Present/Practice exposure anywhere in the curriculum (tag the VocabularyItem fixedPhrase:true if this is deliberate, per lesson-rules.md §5)`);
  });
}

// ---------------------------------------------------------------------------
// Vocabulary / grammar file validation
// ---------------------------------------------------------------------------

function validateVocabFile(relPath, vocabItemsById) {
  const data = readJson(relPath);
  if (!data) return new Set();
  const ids = new Set();
  if (!Array.isArray(data.items)) { fail(`${relPath}: missing "items" array`); return ids; }
  data.items.forEach((item, i) => {
    const ctx = `${relPath} item[${i}] (${item.id})`;
    ['id', 'german', 'article', 'plural', 'english', 'exampleDe', 'exampleEn', 'unitId', 'ttsText'].forEach(f => {
      if (!(f in item)) fail(`${ctx}: missing field "${f}"`);
    });
    if (!/^unit\d{2}_vocab_\d{3}$/.test(item.id || '')) fail(`${ctx}: id does not match unitNN_vocab_NNN`);
    if (ids.has(item.id)) fail(`${ctx}: duplicate vocab id`);
    ids.add(item.id);
    if (vocabItemsById) vocabItemsById.set(item.id, item);
  });
  return ids;
}

function validateGrammarFile(relPath) {
  const data = readJson(relPath);
  if (!data) return new Set();
  const ids = new Set();
  if (!Array.isArray(data.items)) { fail(`${relPath}: missing "items" array`); return ids; }
  data.items.forEach((item, i) => {
    const ctx = `${relPath} item[${i}] (${item.id})`;
    ['id', 'unitId', 'title', 'explanation', 'examples'].forEach(f => {
      if (!(f in item)) fail(`${ctx}: missing field "${f}"`);
    });
    if (!/^unit\d{2}_grammar_\d{3}$/.test(item.id || '')) fail(`${ctx}: id does not match unitNN_grammar_NNN`);
    if (ids.has(item.id)) fail(`${ctx}: duplicate grammar id`);
    ids.add(item.id);
    if (Array.isArray(item.examples)) {
      item.examples.forEach((ex, ei) => {
        if (!ex.de || !ex.en) fail(`${ctx} example[${ei}]: missing de/en`);
      });
    }
  });
  return ids;
}

// ---------------------------------------------------------------------------
// version.json validation
// ---------------------------------------------------------------------------

function validateVersionFile() {
  const data = readJson('content/version.json');
  if (!data) return;
  ['version', 'updatedAt', 'changed'].forEach(f => {
    if (!(f in data)) fail(`content/version.json: missing field "${f}"`);
  });
  if (typeof data.version !== 'number') fail('content/version.json: "version" must be a number');
  if (!Array.isArray(data.changed)) fail('content/version.json: "changed" must be an array');
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

function main() {
  const vocabFiles = fs.existsSync(path.join(ROOT, 'content/vocabulary'))
    ? fs.readdirSync(path.join(ROOT, 'content/vocabulary')).filter(f => f.endsWith('.json'))
    : [];
  const grammarFiles = fs.existsSync(path.join(ROOT, 'content/grammar'))
    ? fs.readdirSync(path.join(ROOT, 'content/grammar')).filter(f => f.endsWith('.json'))
    : [];
  const unitFiles = fs.existsSync(path.join(ROOT, 'content/units'))
    ? fs.readdirSync(path.join(ROOT, 'content/units')).filter(f => f.endsWith('.json'))
    : [];

  let vocabIds = new Set();
  const vocabItemsById = new Map();
  vocabFiles.forEach(f => {
    const ids = validateVocabFile(`content/vocabulary/${f}`, vocabItemsById);
    ids.forEach(id => vocabIds.add(id));
  });

  let grammarIds = new Set();
  grammarFiles.forEach(f => {
    const ids = validateGrammarFile(`content/grammar/${f}`);
    ids.forEach(id => grammarIds.add(id));
  });

  const units = [];
  unitFiles.forEach(f => {
    const relPath = `content/units/${f}`;
    validateUnitFile(relPath, vocabIds, grammarIds);
    const data = readJson(relPath);
    if (data && data.unit && Array.isArray(data.lessons)) units.push({ relPath, data });
  });

  checkForwardReferences(units, vocabItemsById);

  validateVersionFile();

  console.log(`\nChecked ${unitFiles.length} unit file(s), ${vocabFiles.length} vocabulary file(s), ${grammarFiles.length} grammar file(s).`);
  console.log(`Vocabulary ids loaded: ${vocabIds.size}. Grammar ids loaded: ${grammarIds.size}.`);

  if (warnings.length) {
    console.log(`\n${warnings.length} warning(s):`);
    warnings.forEach(w => console.log(`  WARN  ${w}`));
  }

  if (errors.length) {
    console.log(`\n${errors.length} error(s):`);
    errors.forEach(e => console.log(`  FAIL  ${e}`));
    console.log('\nVALIDATION FAILED');
    process.exit(1);
  } else {
    console.log('\nVALIDATION PASSED — all content structurally and rule-compliant.');
    process.exit(0);
  }
}

main();
