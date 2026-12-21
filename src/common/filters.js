/*
 * Filtres de profils : masquer dans les listes les couples, les trans, des mots
 * personnalisés, et les âges hors d'une fourchette.
 *
 * Module pur (aucun accès au DOM ni au stockage), partagé entre le content script,
 * le popup et la page d'options.
 *
 * Un « mot » de la liste se compare aux morceaux du pseudo (ou du texte de la colonne
 * localisation), découpés sur les séparateurs, les chiffres et les majuscules :
 *   « CoupleSansCollier11 » → couple · sans · collier       « Cpl_BDSM75 » → cpl · bdsm
 *   couple     contient « couple »  (par défaut : le morceau contient le mot)
 *   =trav      le morceau est exactement « trav » (évite « travail », « travel »…)
 *   ^trans     le morceau commence par « trans »
 *   lui et elle  plusieurs mots : suite de morceaux entiers (« Lui_et_Elle », « LuiEtElle »)
 * Accents et casse sont ignorés.
 */
(function (global) {
  'use strict';

  function fold(text) {
    return String(text || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  }

  /* Morceaux d'un texte : majuscules, séparateurs et chiffres coupent. */
  function analyse(text) {
    const spaced = String(text || '').replace(/([a-zà-ÿ])([A-ZÀ-Ý])/g, '$1 $2');
    const tokens = fold(spaced).split(/[^a-z]+/).filter(Boolean);
    return { tokens, joined: ' ' + tokens.join(' ') + ' ' };
  }

  function parseWord(raw) {
    let text = String(raw || '').trim();
    if (!text) return null;
    let mode = 'contains';
    if (text[0] === '=') { mode = 'exact'; text = text.slice(1); }
    else if (text[0] === '^') { mode = 'starts'; text = text.slice(1); }
    const word = fold(text).replace(/[^a-z]+/g, ' ').trim();
    if (!word) return null;
    return { word, mode, phrase: word.includes(' ') };
  }

  /* Liste de mots → fonction (analyse) → boolean. */
  function compileWords(list) {
    const rules = (Array.isArray(list) ? list : []).map(parseWord).filter(Boolean);
    if (!rules.length) return null;
    return (info) => rules.some((rule) => {
      if (rule.phrase) return info.joined.includes(' ' + rule.word + ' ');
      if (rule.mode === 'exact') return info.tokens.includes(rule.word);
      if (rule.mode === 'starts') return info.tokens.some((t) => t.startsWith(rule.word));
      return info.tokens.some((t) => t.includes(rule.word));
    });
  }

  function toAge(value) {
    const n = Number(value);
    return Number.isFinite(n) && n >= 13 && n <= 99 ? Math.round(n) : null;
  }

  /* Réglages → filtres prêts à l'emploi. */
  function compile(settings) {
    const s = settings || {};
    const ageMin = toAge(s.ageMin);
    const ageMax = toAge(s.ageMax);
    const ageOn = s.ageFilter !== false && (ageMin !== null || ageMax !== null);
    const compiled = {
      couple: s.blockCouples !== false ? compileWords(s.coupleWords) : null,
      trans: s.blockTrans !== false ? compileWords(s.transWords) : null,
      custom: s.blockCustom !== false ? compileWords(s.customWords) : null,
      inLocation: s.blockInLocation !== false,
      ageMin: ageOn ? ageMin : null,
      ageMax: ageOn ? ageMax : null
    };
    compiled.any = Boolean(compiled.couple || compiled.trans || compiled.custom || ageOn);
    return compiled;
  }

  /* Raison pour laquelle un profil est masqué : 'couple' | 'trans' | 'custom' | 'age' | null.
     profile : { age?, city? } lus sur la ligne de la liste. */
  function blockedBy(compiled, nick, profile) {
    if (!compiled || !compiled.any) return null;
    const nickInfo = analyse(nick);
    const location = compiled.inLocation && profile && profile.city ? analyse(profile.city) : null;
    const groups = [['couple', compiled.couple], ['trans', compiled.trans], ['custom', compiled.custom]];
    for (const [name, matcher] of groups) {
      if (matcher && (matcher(nickInfo) || (location && matcher(location)))) return name;
    }
    const age = profile && Number(profile.age);
    if (age) {
      if (compiled.ageMax && age > compiled.ageMax) return 'age';
      if (compiled.ageMin && age < compiled.ageMin) return 'age';
    }
    return null;
  }

  global.ENFilter = { fold, analyse, compileWords, compile, blockedBy };
})(typeof globalThis !== 'undefined' ? globalThis : window);
