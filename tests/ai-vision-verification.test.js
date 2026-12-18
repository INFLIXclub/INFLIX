import test from 'node:test';
import assert from 'node:assert/strict';
import { shouldVerifyVisualAnalysis } from '../backend/src/ai/vision.js';

test('strong research relevance enables verification', () => {
  assert.equal(shouldVerifyVisualAnalysis([{ score: 0.75 }]), true);
});

test('relevance at the threshold enables verification', () => {
  assert.equal(shouldVerifyVisualAnalysis([{ score: 0.5 }]), true);
});

test('weak research relevance skips verification', () => {
  assert.equal(shouldVerifyVisualAnalysis([{ score: 0.49 }]), false);
});

test('one strong result is enough among weak results', () => {
  assert.equal(shouldVerifyVisualAnalysis([
    { score: 0.2 },
    { score: 0.65 },
    { score: 0.3 },
  ]), true);
});

test('missing or invalid scores do not enable verification', () => {
  assert.equal(shouldVerifyVisualAnalysis([{ title: 'Reference' }]), false);
  assert.equal(shouldVerifyVisualAnalysis([{ score: null }]), false);
  assert.equal(shouldVerifyVisualAnalysis([{ score: NaN }]), false);
  assert.equal(shouldVerifyVisualAnalysis([{ score: Infinity }]), false);
});

test('empty or invalid reference collections skip verification', () => {
  assert.equal(shouldVerifyVisualAnalysis([]), false);
  assert.equal(shouldVerifyVisualAnalysis(null), false);
  assert.equal(shouldVerifyVisualAnalysis(undefined), false);
});

test('standalone character question sends only the new image and rejects unsupported film guesses', async t => {
  const { analyzeImage } = await import('../backend/src/ai/vision.js');
  const { default: sharp } = await import('sharp');
  const { default: OpenAI } = await import('openai');
  process.env.GROQ_API_KEY = 'test';
  const square = background => sharp({ create: { width: 160, height: 160, channels: 3, background } }).png().toBuffer();
  const imageBuffer = await square('red');
  let calls = 0;
  t.mock.method(OpenAI.Chat.Completions.prototype, 'create', async ({messages}) => {
    calls++;
    assert.doesNotMatch(JSON.stringify(messages), /unrelated previous movie/);
    const images = messages.at(-1).content.filter(part => part.type === 'image_url');
    assert.equal(images.length, 1);
    const pixel = await sharp(Buffer.from(images[0].image_url.url.split(',')[1], 'base64')).raw().toBuffer();
    assert.ok(pixel[0] > 200 && pixel[2] < 30);
    return { choices: [{ message: { content: JSON.stringify({
      title: 'Billy Bathgate', category: 'film', source: 'Billy Bathgate',
      description: 'Billy Bathgate', answer: 'Billy Bathgate played by Loren Dean',
      confidence: 'high', visibleText: [], identities: ['Billy'], limitations: [],
      metadata: [], facts: ['1991'], sources: [{url:'https://example.org'}],
    }) } }] };
  });
  const result = await analyzeImage({ imageBuffer, mimeType: 'image/png', newImage: true,
    contextImages: [{ buffer: await square('blue'), mimeType: 'image/png' }],
    history: [{role:'assistant', content:'unrelated previous movie'}], question:'Who is this character?' });
  assert.equal(calls, 1);
  assert.equal(result.confidence, 'uncertain');
  assert.doesNotMatch(JSON.stringify(result), /Billy|Loren|1991|example.org/);
});

test('a verified draft that changes films cannot replace the visual evidence', async () => {
  const { filmEvidence } = await import('../backend/src/ai/vision.js');
  const draft = { title:'Meet Joe Black', visibleText:['Meet Joe Black'], confidence:'high' };
  const result = filmEvidence(draft, {...draft, title:'Billy Bathgate'}, [], 'Who is this character?');
  assert.equal(result.confidence, 'uncertain');
  assert.deepEqual(result.sources, []);
});

test('a scene lead without printed credits remains tentative and links supporting film details', async () => {
  const { sceneLead } = await import('../backend/src/ai/vision.js');
  const { selectRelevantImageSequences } = await import('../backend/src/ai/memory.js');
  const lead = {source:'Example Film',objects:['piano'], metadata:[
    {label:'Character', value:'Example Role'}, {label:'Scene clue',value:'the piano on the beach'}]};
  const result = sceneLead(lead,[{url:'https://www.tcm.com/film',title:'Example Film',snippet:'Example Role plays the piano on the beach',score:0.8}]);
  assert.match(result.answer,/best guess.*Example Role/);
  assert.equal(result.sources.length,1);
  assert.equal(result.suggestedQuestions.length,2);
  assert.equal(sceneLead(lead,[]).confidence,'uncertain');
  assert.equal(sceneLead(lead,[{url:'https://www.tcm.com/film',title:'Example Film',
    snippet:'Example Role in formal attire',score:0.99}]).sources.length,0);
  assert.deepEqual(selectRelevantImageSequences('guess yoursekf',[
    {sequence:1,role:'user',attachmentIds:['a'],content:'Who is this character?'},
    {sequence:2,role:'assistant',content:'Uncertain'}]),[1]);
});
