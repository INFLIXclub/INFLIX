import test from 'node:test';
import assert from 'node:assert/strict';
import {
  shouldResearchEntertainment,
  classifyEntertainmentResearch,
  selectEntertainmentResearchProfile,
  resolveEntertainmentResearchQuestion,
  buildEntertainmentSearchQuery,
} from '../backend/src/ai/research.js';

test('detects requests for current entertainment rankings', () => {
  assert.equal(shouldResearchEntertainment('Latest IMDb thriller rankings'), true);
  assert.equal(shouldResearchEntertainment('Highest-rated Korean movies today'), true);
});

test('detects current-year release questions', () => {
  assert.equal(shouldResearchEntertainment('Which movies released in 2026?'), true);
});

test('does not research ordinary timeless movie questions', () => {
  assert.equal(shouldResearchEntertainment('Tell me about Inception'), false);
  assert.equal(shouldResearchEntertainment('Explain the ending of Interstellar'), false);
});

test('rejects empty, invalid and oversized questions', () => {
  assert.equal(shouldResearchEntertainment(''), false);
  assert.equal(shouldResearchEntertainment(null), false);
  assert.equal(shouldResearchEntertainment('x'.repeat(4001)), false);
});

test('builds a bounded search query only when research is needed', () => {
  const query = buildEntertainmentSearchQuery('Latest IMDb thriller rankings');

  assert.match(query, /IMDb/);
  assert.match(query, /thriller rankings/i);
  assert.doesNotMatch(query, /verified factual information/i);
  assert.equal(buildEntertainmentSearchQuery('Hello'), '');
  assert.equal(buildEntertainmentSearchQuery(null), '');
});

test('normalizes whitespace in search queries', () => {
  const query = buildEntertainmentSearchQuery('Latest   IMDb   rankings');

  assert.ok(query);
  assert.doesNotMatch(query, /Latest\s{2,}IMDb/);
});

test('does not research unrelated current information', () => {
  assert.equal(shouldResearchEntertainment('What is the weather today?'), false);
  assert.equal(shouldResearchEntertainment('What is current in physics?'), false);
  assert.equal(shouldResearchEntertainment('Latest technology news'), false);
  assert.equal(shouldResearchEntertainment('What is popular right now?'), false);
});

test('still detects current entertainment questions', () => {
  assert.equal(shouldResearchEntertainment('What are the latest Korean thriller movies?'), true);
  assert.equal(shouldResearchEntertainment('What is trending on Netflix today?'), true);
  assert.equal(shouldResearchEntertainment('Where can I watch this movie currently?'), true);
});

test('researches factual movie metadata questions', () => {
  assert.equal(shouldResearchEntertainment('Who directed Inception?'), true);
  assert.equal(shouldResearchEntertainment('Who is in the cast of Parasite?'), true);
  assert.equal(shouldResearchEntertainment('What is the runtime of Interstellar?'), true);
});

test('researches factual anime metadata questions', () => {
  assert.equal(shouldResearchEntertainment('Which studio animated Frieren?'), true);
  assert.equal(shouldResearchEntertainment('How many episodes does this anime have?'), true);
  assert.equal(shouldResearchEntertainment('What is the correct watch order for this anime?'), true);
});

test('does not research ordinary entertainment opinions or plot discussions', () => {
  assert.equal(shouldResearchEntertainment('Was Inception a good movie?'), false);
  assert.equal(shouldResearchEntertainment('Explain the ending of Interstellar'), false);
  assert.equal(shouldResearchEntertainment('Recommend a psychological thriller'), false);
});

test('metadata search queries preserve the requested subject', () => {
  const query = buildEntertainmentSearchQuery('Who directed Inception?');

  assert.equal(query, 'Who directed Inception');
  assert.doesNotMatch(query, /verified factual information/i);
});

test('researches deep entertainment investigations', () => {
  for (const question of [
    'What are the hidden details in this anime?',
    'Find the Easter eggs in this movie',
    'Is this fan theory actually confirmed?',
    'Is this character theory canon?',
    'Explain the symbolism in this film',
    'Explain the foreshadowing in this series',
    'Explain the complete lore and timeline of this franchise',
    'What inspired this director?',
    'What happened behind the scenes during production?',
    'What are the connections between these movies?',
  ]) {
    assert.equal(shouldResearchEntertainment(question), true, question);
  }
});

test('deep research queries preserve the actual investigation', () => {
  for (const question of [
    'What are the hidden details in this anime?',
    'Is this fan theory actually confirmed?',
    'Explain the symbolism in this film',
  ]) {
    const query = buildEntertainmentSearchQuery(question);
    assert.equal(query, question.replace(/[?!.,]+$/, ''));
    assert.doesNotMatch(query, /verified factual information/i);
  }
});

test('ordinary entertainment conversations still avoid unnecessary research', () => {
  for (const question of [
    'Was Inception a good movie?',
    'Explain the ending of Interstellar',
    'Recommend a psychological thriller',
    'Hey, what are you watching?',
  ]) {
    assert.equal(shouldResearchEntertainment(question), false, question);
  }
});


test('temporal follow-ups retain entertainment recommendation context', () => {
  const history = [
    { role: 'user', content: 'Recommend psychological thriller movies' },
    { role: 'assistant', content: 'Try Prisoners and Gone Girl.' },
  ];

  const resolved = resolveEntertainmentResearchQuestion('in 2025', history);

  assert.match(resolved, /psychological thriller movies/i);
  assert.match(resolved, /2025/);
  assert.equal(shouldResearchEntertainment(resolved), true);
});

test('temporal follow-ups replace earlier requested years', () => {
  const history = [
    { role: 'user', content: 'Recommend Korean movies in 2026' },
    { role: 'assistant', content: 'Here are some recommendations.' },
  ];

  const resolved = resolveEntertainmentResearchQuestion('2025', history);

  assert.match(resolved, /Korean movies/i);
  assert.match(resolved, /2025/);
  assert.doesNotMatch(resolved, /2026/);
});

test('consecutive temporal corrections retain the original topic', () => {
  const history = [
    { role: 'user', content: 'Recommend horror movies' },
    { role: 'assistant', content: 'Here are some picks.' },
    { role: 'user', content: 'in 2026' },
    { role: 'assistant', content: 'Here are newer picks.' },
  ];

  const resolved = resolveEntertainmentResearchQuestion('in 2025', history);

  assert.match(resolved, /horror movies/i);
  assert.match(resolved, /2025/);
  assert.doesNotMatch(resolved, /2026/);
});

test('temporal resolver does not cross unrelated topics', () => {
  const history = [
    { role: 'user', content: 'Recommend horror movies' },
    { role: 'assistant', content: 'Try The Thing.' },
    { role: 'user', content: 'Explain inflation' },
    { role: 'assistant', content: 'Inflation is a rise in prices.' },
  ];

  assert.equal(
    resolveEntertainmentResearchQuestion('in 2025', history),
    'in 2025'
  );
});

test('ordinary questions are not rewritten by temporal resolution', () => {
  const history = [
    { role: 'user', content: 'Recommend movies' },
  ];

  for (const question of [
    'Hello',
    'Who created you?',
    'Explain the ending of Inception',
    'What is the weather today?',
    'Which one should I watch first?',
  ]) {
    assert.equal(
      resolveEntertainmentResearchQuestion(question, history),
      question
    );
  }
});

test('temporal resolution safely handles missing context', () => {
  assert.equal(resolveEntertainmentResearchQuestion('2025'), '2025');
  assert.equal(resolveEntertainmentResearchQuestion('2025', null), '2025');
  assert.equal(resolveEntertainmentResearchQuestion(null), '');
  assert.equal(resolveEntertainmentResearchQuestion(''), '');
});

test('temporal resolution excludes assistant response content', () => {
  const history = [
    { role: 'user', content: 'Recommend thriller movies' },
    { role: 'assistant', content: 'Unverified title and unrelated details' },
  ];

  const resolved = resolveEntertainmentResearchQuestion(
    'last year',
    history,
    new Date('2026-06-15T12:00:00Z'),
  );

  assert.match(resolved, /thriller movies/i);
  assert.match(resolved, /2025/);
  assert.doesNotMatch(resolved, /Unverified title/);
});

test('temporal resolver avoids forwarding personal historical context', () => {
  for (const content of [
    'Recommend movies for my account',
    'Recommend movies because I live in Mumbai',
    'Recommend movies for someone@example.com',
    'Recommend movies using my secret token',
  ]) {
    assert.equal(
      resolveEntertainmentResearchQuestion('in 2025', [
        { role: 'user', content },
      ]),
      'in 2025',
      content
    );
  }
});

test('temporal resolver retains simple recommendation requests', () => {
  const resolved = resolveEntertainmentResearchQuestion('in 2025', [
    { role: 'user', content: 'Gimme some Korean thriller movies' },
  ]);

  assert.match(resolved, /Korean thriller movies/i);
  assert.match(resolved, /2025/);
});

test('research year detection adapts to the runtime calendar', () => {
  const year = new Date().getUTCFullYear();

  for (const requestedYear of [year - 1, year, year + 1]) {
    assert.equal(
      shouldResearchEntertainment(`Recommend movies in ${requestedYear}`),
      true
    );
  }
});

test('explicit historical release requests can trigger research', () => {
  assert.equal(
    shouldResearchEntertainment('Recommend thriller movies from 1995'),
    true
  );
});

test('year references alone do not trigger entertainment research', () => {
  const year = new Date().getUTCFullYear();

  assert.equal(shouldResearchEntertainment(String(year)), false);
  assert.equal(
    shouldResearchEntertainment(`Explain inflation in ${year}`),
    false
  );
});

test('classifies ordinary conversations without research', () => {
  for (const question of [
    'Hello',
    'Recommend a psychological thriller',
    'Explain the ending of Interstellar',
    'Was Inception a good movie?',
    'What is the weather today?',
  ]) {
    assert.equal(
      classifyEntertainmentResearch(question),
      'none',
      question
    );
  }
});

test('classifies changing entertainment information', () => {
  for (const question of [
    'Latest IMDb thriller rankings',
    'Recommend movies released in 2025',
    'What is trending on Netflix today?',
    'Where can I watch this movie currently?',
    'What anime is upcoming this year?',
  ]) {
    assert.equal(
      classifyEntertainmentResearch(question),
      'current',
      question
    );
  }
});

test('classifies factual entertainment metadata', () => {
  for (const question of [
    'Who directed Inception?',
    'Who is in the cast of Parasite?',
    'What is the runtime of Interstellar?',
    'Which studio animated Frieren?',
    'How many episodes does this anime have?',
  ]) {
    assert.equal(
      classifyEntertainmentResearch(question),
      'metadata',
      question
    );
  }
});

test('classifies deep entertainment investigations', () => {
  for (const question of [
    'Is this fan theory actually confirmed?',
    'What inspired this director?',
    'Explain the complete lore of this franchise',
    'What happened behind the scenes during production?',
    'Find the Easter eggs in this movie',
  ]) {
    assert.equal(
      classifyEntertainmentResearch(question),
      'deep',
      question
    );
  }
});

test('deep investigations take precedence over current information', () => {
  assert.equal(
    classifyEntertainmentResearch(
      'Latest confirmed canon and lore of this anime'
    ),
    'deep'
  );
});

test('research classification preserves the boolean interface', () => {
  for (const question of [
    null,
    '',
    'x'.repeat(4001),
    'Hello',
    'Who directed Inception?',
    'Latest movie releases',
    'Is this fan theory confirmed?',
  ]) {
    assert.equal(
      shouldResearchEntertainment(question),
      classifyEntertainmentResearch(question) !== 'none'
    );
  }
});

test('planned viewing times do not require current research', () => {
  for (const question of [
    'Recommend a movie for tonight',
    'Suggest some horror movies for today',
    'What movie should we watch tonight?',
    'What should I watch tonight?',
    'Gimme some thriller movies for tonight',
    'Give me some anime to watch today',
  ]) {
    assert.equal(
      classifyEntertainmentResearch(question),
      'none',
      question
    );
    assert.equal(buildEntertainmentSearchQuery(question), '');
  }
});

test('explicit freshness overrides ordinary viewing-time intent', () => {
  for (const question of [
    'Recommend the latest horror movies for tonight',
    'Suggest movies released today',
    'Recommend current IMDb top-rated movies for tonight',
    'Recommend movies from 2025 for tonight',
    'Suggest upcoming anime for tonight',
  ]) {
    assert.equal(
      classifyEntertainmentResearch(question),
      'current',
      question
    );
  }
});

test('current factual questions retain research without recommendation intent', () => {
  for (const question of [
    'What movies were released today?',
    'What is trending on Netflix tonight?',
    'What is the current IMDb rating of this movie?',
  ]) {
    assert.equal(
      classifyEntertainmentResearch(question),
      'current',
      question
    );
  }
});

test('viewing-time optimization does not suppress deep investigations', () => {
  assert.equal(
    classifyEntertainmentResearch(
      'Recommend movies for tonight and explain their hidden details'
    ),
    'deep'
  );
});

test('detects natural streaming availability questions', () => {
  for (const question of [
    'Where can I watch Interstellar?',
    'Where can we stream Inception?',
    'Is Parasite available on Netflix?',
    'Where is Interstellar streaming?',
    'Where can I watch this movie tonight?',
  ]) {
    assert.equal(
      classifyEntertainmentResearch(question),
      'current',
      question
    );

    assert.ok(buildEntertainmentSearchQuery(question));
  }
});

test('detects entertainment release and renewal status questions', () => {
  for (const question of [
    'When is the next season coming out?',
    'Has this anime been renewed?',
    'Is the movie officially cancelled?',
    'Has the film been delayed?',
    'When will the next episode air?',
  ]) {
    assert.equal(
      classifyEntertainmentResearch(question),
      'current',
      question
    );
  }
});

test('detects natural entertainment metadata questions', () => {
  for (const question of [
    'Who plays Batman in The Dark Knight?',
    'Who voices this anime character?',
    'How long is the movie?',
    'How many seasons does this show have?',
    'Who is the director of Inception?',
  ]) {
    assert.equal(
      classifyEntertainmentResearch(question),
      'metadata',
      question
    );
  }
});

test('release status detection does not capture unrelated topics', () => {
  for (const question of [
    'Has my subscription been renewed?',
    'Is my flight cancelled?',
    'Has the delivery been delayed?',
    'When is my package coming out?',
    'Recommend a good movie',
  ]) {
    assert.equal(
      classifyEntertainmentResearch(question),
      'none',
      question
    );
  }
});

test('ordinary conversations receive no research profile', () => {
  for (const question of [
    'Hello',
    'Recommend a movie for tonight',
    'Explain the ending of Interstellar',
    null,
    '',
  ]) {
    assert.equal(
      selectEntertainmentResearchProfile(question),
      null
    );
  }
});

test('metadata research uses a lightweight search profile', () => {
  assert.deepEqual(
    selectEntertainmentResearchProfile('Who directed Inception?'),
    {
      searchDepth: 'basic',
      timeout: 3,
      maxResults: 3,
      snippetLimit: 600,
    }
  );
});

test('current information uses a targeted search profile', () => {
  assert.deepEqual(
    selectEntertainmentResearchProfile('Latest movie releases'),
    {
      searchDepth: 'basic',
      timeout: 5,
      maxResults: 5,
      snippetLimit: 800,
    }
  );
});

test('deep investigations retain advanced research', () => {
  assert.deepEqual(
    selectEntertainmentResearchProfile(
      'Find confirmed canon and lore of this anime'
    ),
    {
      searchDepth: 'advanced',
      timeout: 8,
      maxResults: 6,
      snippetLimit: 1200,
    }
  );
});

test('research profiles cannot be accidentally mutated', () => {
  const profile = selectEntertainmentResearchProfile(
    'Who directed Inception?'
  );

  assert.equal(Object.isFrozen(profile), true);

  assert.throws(() => {
    profile.timeout = 100;
  }, TypeError);

  assert.equal(
    selectEntertainmentResearchProfile(
      'Who directed Inception?'
    ).timeout,
    3
  );
});

test('historical research rejects unrecognized personal information', () => {
  for (const content of [
    'Recommend movies for Alex',
    'Recommend movies near 42 Park Street',
    'Recommend Korean movies for Sarah',
    'Recommend horror movies 9876543210',
    'Recommend movies Acme Corporation',
    'Recommend movies apartment 204',
    'Recommend movies with confidential details',
  ]) {
    assert.equal(
      resolveEntertainmentResearchQuestion('in 2025', [
        { role: 'user', content },
      ]),
      'in 2025',
      content,
    );
  }
});

test('historical research reconstructs recognized entertainment topics', () => {
  for (const [content, expected] of [
    [
      'Gimme some Korean thriller movies',
      'korean thriller movies',
    ],
    [
      'Suggest Japanese horror films',
      'japanese horror films',
    ],
    [
      'Recommend psychological thriller movies',
      'psychological thriller movies',
    ],
    [
      'Recommend some Telugu movies for tonight',
      'telugu movies',
    ],
    [
      'Recommend sci-fi movies to watch',
      'sci-fi movies',
    ],
  ]) {
    assert.equal(
      resolveEntertainmentResearchQuestion('in 2025', [
        { role: 'user', content },
      ]),
      `Recommend ${expected} — requested time period: 2025`,
    );
  }
});

test('historical research does not strip years from movie titles', () => {
  for (const content of [
    'Recommend movies like 1917',
    'Recommend movies similar to 2001',
    'Recommend 1917',
  ]) {
    assert.equal(
      resolveEntertainmentResearchQuestion('in 2025', [
        { role: 'user', content },
      ]),
      'in 2025',
    );
  }
});

test('relative temporal follow-ups resolve to explicit calendar years', () => {
  const history = [
    { role: 'user', content: 'Recommend horror movies' },
  ];

  const now = new Date('2026-12-31T23:59:59Z');

  for (const [question, year] of [
    ['last year', 2025],
    ['this year', 2026],
    ['next year', 2027],
    ['what about next year?', 2027],
  ]) {
    const resolved = resolveEntertainmentResearchQuestion(
      question,
      history,
      now,
    );

    assert.equal(
      resolved,
      `Recommend horror movies — requested time period: ${year}`,
    );

    assert.equal(
      shouldResearchEntertainment(resolved),
      true,
    );
  }
});

test('relative research years adapt across calendar rollover', () => {
  const history = [
    { role: 'user', content: 'Recommend Korean movies' },
  ];

  assert.match(
    resolveEntertainmentResearchQuestion(
      'this year',
      history,
      new Date('2026-12-31T23:59:59Z'),
    ),
    /2026$/,
  );

  assert.match(
    resolveEntertainmentResearchQuestion(
      'this year',
      history,
      new Date('2027-01-01T00:00:00Z'),
    ),
    /2027$/,
  );
});

test('unsupported historical context blocks earlier topic reuse', () => {
  const history = [
    { role: 'user', content: 'Recommend Korean movies' },
    { role: 'user', content: 'Recommend movies for Alex' },
  ];

  assert.equal(
    resolveEntertainmentResearchQuestion('in 2025', history),
    'in 2025',
  );
});

test('historical research requires a recognized media type', () => {
  for (const content of [
    'Recommend Korean',
    'Recommend psychological',
    'Recommend action',
  ]) {
    assert.equal(
      resolveEntertainmentResearchQuestion('in 2025', [
        { role: 'user', content },
      ]),
      'in 2025',
    );
  }
});

test('historical research safely normalizes planned viewing times', () => {
  for (const suffix of [
    'today',
    'tonight',
    'for today',
    'for tonight',
    'to watch today',
    'to watch tonight',
  ]) {
    assert.equal(
      resolveEntertainmentResearchQuestion('in 2025', [
        {
          role: 'user',
          content: `Recommend some Telugu movies ${suffix}`,
        },
      ]),
      'Recommend telugu movies — requested time period: 2025',
    );
  }

  assert.equal(
    resolveEntertainmentResearchQuestion('in 2025', [
      {
        role: 'user',
        content: 'Recommend movies for Alex tonight',
      },
    ]),
    'in 2025',
  );
});

test('genre follow-ups preserve the previously requested release year', () => {
  const history = [
    { role: 'user', content: 'Recommend movies from 2025' },
    { role: 'assistant', content: 'Here are some recommendations.' },
  ];

  const resolved = resolveEntertainmentResearchQuestion(
    'What about thrillers?',
    history,
  );

  assert.match(resolved, /thrillers/i);
  assert.match(resolved, /movies/i);
  assert.match(resolved, /2025/);
  assert.equal(shouldResearchEntertainment(resolved), true);
});

test('genre refinements preserve language and release year', () => {
  const history = [
    { role: 'user', content: 'Recommend Korean movies from 2025' },
  ];

  const resolved = resolveEntertainmentResearchQuestion(
    'Only horror',
    history,
  );

  assert.match(resolved, /korean/i);
  assert.match(resolved, /horror/i);
  assert.match(resolved, /movies/i);
  assert.match(resolved, /2025/);
  assert.equal(shouldResearchEntertainment(resolved), true);
});

test('temporal corrections support explicit released-in phrasing', () => {
  const history = [
    { role: 'user', content: 'Recommend movies released in 2025' },
  ];

  const resolved = resolveEntertainmentResearchQuestion(
    'What about 2024?',
    history,
  );

  assert.equal(
    resolved,
    'Recommend movies — requested time period: 2024',
  );
});

test('language follow-ups preserve genre and release year', () => {
  const history = [
    { role: 'user', content: 'Recommend horror movies from 2025' },
  ];

  const resolved = resolveEntertainmentResearchQuestion(
    'What about Korean?',
    history,
  );

  assert.match(resolved, /korean/i);
  assert.match(resolved, /horror/i);
  assert.match(resolved, /movies/i);
  assert.match(resolved, /2025/);
  assert.equal(shouldResearchEntertainment(resolved), true);
});

test('genre follow-ups retain the most recent temporal correction', () => {
  const history = [
    { role: 'user', content: 'Recommend movies from 2026' },
    { role: 'assistant', content: 'Here are some picks.' },
    { role: 'user', content: 'What about 2025?' },
    { role: 'assistant', content: 'Here are different picks.' },
  ];

  const resolved = resolveEntertainmentResearchQuestion(
    'Only horror',
    history,
  );

  assert.match(resolved, /horror/i);
  assert.match(resolved, /movies/i);
  assert.match(resolved, /2025/);
  assert.doesNotMatch(resolved, /2026/);
  assert.equal(shouldResearchEntertainment(resolved), true);
});

test('genre follow-ups never cross unrelated historical requests', () => {
  const history = [
    { role: 'user', content: 'Recommend movies from 2025' },
    { role: 'user', content: 'Explain JavaScript functions' },
  ];

  assert.equal(
    resolveEntertainmentResearchQuestion('Only horror', history),
    'Only horror',
  );
});

test('genre follow-ups reject unsupported private historical context', () => {
  for (const content of [
    'Recommend movies for Alex from 2025',
    'Recommend movies for someone@example.com',
    'Recommend movies using my secret token',
  ]) {
    assert.equal(
      resolveEntertainmentResearchQuestion('Only horror', [
        { role: 'user', content },
      ]),
      'Only horror',
      content,
    );
  }
});

test('genre follow-ups do not reconstruct assistant-only context', () => {
  assert.equal(
    resolveEntertainmentResearchQuestion('Only horror', [
      {
        role: 'assistant',
        content: 'Recommend Korean movies from 2025',
      },
    ]),
    'Only horror',
  );
});

test('chained refinements preserve the complete entertainment intent', () => {
  const history = [
    { role: 'user', content: 'Recommend movies from 2026' },
    { role: 'user', content: 'Only horror' },
    { role: 'user', content: 'What about Korean?' },
  ];

  assert.equal(
    resolveEntertainmentResearchQuestion('What about 2025?', history),
    'Recommend korean horror movies — requested time period: 2025',
  );
});

test('new genre replaces the previous genre constraint', () => {
  const history = [
    { role: 'user', content: 'Recommend Korean horror movies from 2025' },
  ];

  assert.equal(
    resolveEntertainmentResearchQuestion('What about comedy?', history),
    'Recommend korean comedy movies — requested time period: 2025',
  );
});

test('new language replaces the previous language constraint', () => {
  const history = [
    { role: 'user', content: 'Recommend Korean horror movies from 2025' },
  ];

  assert.equal(
    resolveEntertainmentResearchQuestion('What about Japanese?', history),
    'Recommend japanese horror movies — requested time period: 2025',
  );
});

test('timeless genre refinements avoid unnecessary web research', () => {
  const resolved = resolveEntertainmentResearchQuestion(
    'Only horror',
    [{ role: 'user', content: 'Recommend movies' }],
  );

  assert.equal(resolved, 'Recommend horror movies');
  assert.equal(shouldResearchEntertainment(resolved), false);
});

test('chained refinements cannot cross unsupported historical context', () => {
  const history = [
    { role: 'user', content: 'Recommend Korean movies from 2025' },
    { role: 'user', content: 'Recommend movies for my private account' },
    { role: 'user', content: 'Only horror' },
  ];

  assert.equal(
    resolveEntertainmentResearchQuestion('What about 2024?', history),
    'What about 2024?',
  );
});

test('research refinements reject unrecognized additional information', () => {
  const history = [
    { role: 'user', content: 'Recommend movies from 2025' },
  ];

  for (const question of [
    'Only horror for Alex',
    'What about Korean for my account?',
    'Only horror using my secret token',
  ]) {
    assert.equal(
      resolveEntertainmentResearchQuestion(question, history),
      question,
    );
  }
});

test('research reconstruction respects its bounded history window', () => {
  const history = [
    { role: 'user', content: 'Recommend Korean movies from 2025' },
    ...Array.from({ length: 8 }, () => ({
      role: 'assistant',
      content: 'An earlier response.',
    })),
  ];

  assert.equal(
    resolveEntertainmentResearchQuestion('Only horror', history),
    'Only horror',
  );
});

test('explicit movie production metadata requests trigger research', () => {
  for (const question of [
    'Tell me about Meet Joe Black (1998), including the director, cast, runtime and budget.',
    'Tell me the director and cast of this movie',
    'What is the production budget of Inception?',
    'Give me the cast and runtime of Interstellar',
    'What is the budget of this film?',
  ]) {
    assert.equal(
      classifyEntertainmentResearch(question),
      'metadata',
      question,
    );

    assert.ok(buildEntertainmentSearchQuery(question));
  }
});

test('unrelated metadata requests do not trigger entertainment research', () => {
  for (const question of [
    'Help me plan my monthly budget',
    'Explain the JavaScript runtime',
    'How do I cast a variable in Python?',
    'How do I become a company director?',
    'Compare the runtime of these algorithms',
  ]) {
    assert.equal(
      classifyEntertainmentResearch(question),
      'none',
      question,
    );
  }
});

test('informal movie recommendations retain context during year follow-ups', () => {
  const history = [
    {
      role: 'user',
      content: 'Gimme crazy movie suggestions',
    },
  ];

  const resolved = resolveEntertainmentResearchQuestion(
    'In 2026',
    history,
  );

  assert.match(resolved, /\bmovies?\b/i);
  assert.match(resolved, /\bcrazy\b/i);
  assert.match(resolved, /\b2026\b/);
  assert.equal(
    classifyEntertainmentResearch(resolved),
    'current',
  );
});

test('informal current movie requests produce focused search queries', () => {
  assert.equal(
    buildEntertainmentSearchQuery(
      'Gimme some crazy movies from 2026'
    ),
    'crazy movies from 2026',
  );
});

test('search queries preserve reconstructed year and genre constraints', () => {
  assert.equal(
    buildEntertainmentSearchQuery(
      'Recommend korean horror movies — requested time period: 2026'
    ),
    'korean horror movies 2026',
  );
});

test('search queries preserve requested entertainment language and mood', () => {
  assert.equal(
    buildEntertainmentSearchQuery(
      'Suggest some Japanese psychological thriller movies from 2026'
    ),
    'Japanese psychological thriller movies from 2026',
  );
});

test('search queries preserve specific production metadata requests', () => {
  const query = buildEntertainmentSearchQuery(
    'Tell me about Interstellar, including its director, cast and production budget'
  );

  assert.match(query, /Interstellar/);
  assert.match(query, /director/);
  assert.match(query, /cast/);
  assert.match(query, /production budget/);
  assert.doesNotMatch(query, /verified factual information/i);
});

test('ordinary conversations still produce no outbound search query', () => {
  for (const question of [
    'Yoooo bro',
    'Who made you?',
    'Recommend a good movie',
    'Explain the ending of Interstellar',
  ]) {
    assert.equal(buildEntertainmentSearchQuery(question), '');
  }
});

test('resolves contextual movie box office questions', () => {
  const question = resolveEntertainmentResearchQuestion(
    'What was its box office?',
    [{role: 'user', content: 'Tell me about the movie Interstellar'}],
  );

  assert.equal(
    question,
    'Movie or entertainment title: Interstellar — worldwide box office',
  );

  assert.equal(shouldResearchEntertainment(question), true);

  assert.equal(
    buildEntertainmentSearchQuery(question),
    'Interstellar worldwide box office',
  );
});

test('resolves contextual production budget questions', () => {
  const question = resolveEntertainmentResearchQuestion(
    'What was its budget?',
    [{role: 'user', content: 'Who directed Fight Club?'}],
  );

  assert.equal(
    buildEntertainmentSearchQuery(question),
    'Fight Club production budget',
  );
});

test('resolves contextual anime episode counts', () => {
  const question = resolveEntertainmentResearchQuestion(
    'How many episodes?',
    [{role: 'user', content: 'Tell me about the anime Frieren'}],
  );

  assert.equal(shouldResearchEntertainment(question), true);

  assert.equal(
    buildEntertainmentSearchQuery(question),
    'Frieren episode count',
  );
});

test('preserves subject across consecutive metadata follow-ups', () => {
  const question = resolveEntertainmentResearchQuestion(
    'And its runtime?',
    [
      {role: 'user', content: 'Who directed Inception?'},
      {role: 'user', content: 'What was its budget?'},
      {role: 'user', content: 'What was its box office?'},
    ],
  );

  assert.equal(
    buildEntertainmentSearchQuery(question),
    'Inception runtime',
  );
});

test('metadata resolution does not cross unrelated topics', () => {
  const question = 'What was its budget?';

  assert.equal(
    resolveEntertainmentResearchQuestion(question, [
      {role: 'user', content: 'Who directed Inception?'},
      {role: 'user', content: 'Help me with my business'},
    ]),
    question,
  );
});

test('metadata resolution does not inherit private subjects', () => {
  const question = 'What was its budget?';

  assert.equal(
    resolveEntertainmentResearchQuestion(question, [
      {role: 'user', content: 'Tell me about my private account'},
    ]),
    question,
  );
});

test('metadata resolution does not trust assistant-generated subjects', () => {
  const question = 'What was its budget?';

  assert.equal(
    resolveEntertainmentResearchQuestion(question, [
      {role: 'assistant', content: 'Tell me about the movie Inception'},
    ]),
    question,
  );
});

test('ambiguous historical subjects are not automatically sent to research', () => {
  const question = 'What was its budget?';

  assert.equal(
    resolveEntertainmentResearchQuestion(question, [
      {role: 'user', content: 'Tell me about Acme'},
    ]),
    question,
  );
});
