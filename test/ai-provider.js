// A fake OpenAI-compatible model provider. Replies are chosen by words in the prompt, so
// each test names the behaviour it needs ("two edits", "chunk-proofread", ...).
import {createServer} from 'node:http';

export async function startProvider() {
  const calls = [];
  const routeCalls = [];
  const capacityChecks = [];
  let server;
  server = createServer(async (request, response) => {
    if (request.method === 'POST' && request.url === '/api/show') {
      let body = '';
      for await (const chunk of request) body += chunk;
      response.setHeader('Content-Type', 'application/json');
      const model = JSON.parse(body).model;
      response.end(
        JSON.stringify(
          model === 'qwen-local'
            ? {capabilities: ['thinking', 'completion'], details: {family: 'qwen35'}}
            : {},
        ),
      );
      return;
    }
    if (request.method === 'GET' && request.url === '/api/ps') {
      capacityChecks.push(calls.length);
      response.setHeader('Content-Type', 'application/json');
      response.end(JSON.stringify({models: [{model: 'qwen-local', context_length: 4096}]}));
      return;
    }
    if (request.method === 'GET' && request.url === '/v1/models') {
      response.setHeader('Content-Type', 'application/json');
      response.end(
        JSON.stringify({
          data: [
            {id: 'openrouter/free', context_length: 128000},
            {id: 'fast-local', context_length: 16384, max_completion_tokens: 16384},
          ],
        }),
      );
      return;
    }
    let body = '';
    for await (const chunk of request) body += chunk;
    const payload = JSON.parse(body);
    const content = payload.messages.at(-1).content;
    // Multi-section turns route first; recorded apart so section counts hold.
    if (content.includes('"shared_text"')) {
      routeCalls.push(payload);
      const route = content.includes('route-search') ? 'search' : 'edit_sections';
      const tool = {name: route, pattern: 'He go', ignore_case: false, start: 0, end: 0};
      response.setHeader('Content-Type', 'application/json');
      response.end(
        JSON.stringify({
          choices: [
            {
              message: {content: JSON.stringify({answer: '', changes: [], tools: [tool]})},
              finish_reason: 'stop',
            },
          ],
        }),
      );
      return;
    }
    calls.push(payload);
    if (!payload.max_tokens) await new Promise((resolve) => setTimeout(resolve, 40));
    let reply = {answer: 'Ready', edits: []};
    if (content.includes('two edits'))
      reply = {
        answer: 'Two changes to review.',
        edits: [
          {before: 'first', after: 'FIRST'},
          {before: 'second', after: 'SECOND'},
        ],
      };
    if (content.includes('name agents'))
      reply = {
        answer: 'Ask /Time or (/time), not /times, /time/log, /time.md or a/time.',
        edits: [],
      };
    if (content.includes('expand launch'))
      reply = {
        answer: 'Here is a practical first step.',
        edits: [
          {
            before: '- [ ] Plan launch',
            after: '- [ ] Draft the launch outline\n- [ ] Review the launch outline',
          },
        ],
      };
    if (content.includes('make it shorter'))
      reply = {
        answer: 'A shorter first step.',
        edits: [
          {
            before: '- [ ] Draft the launch outline\n- [ ] Review the launch outline',
            after: '- [ ] Draft and review the launch outline',
          },
        ],
      };
    if (content.includes('reference first draft'))
      reply = {
        answer: 'Two proposals.',
        edits: [
          {before: 'first task', after: 'first actionable task'},
          {before: 'second task', after: 'second actionable task'},
        ],
      };
    if (content.includes('make @2 shorter'))
      reply = {
        answer: 'Revised the second proposal.',
        changes: [
          {
            id: '@2',
            before: JSON.parse(content).blocks.find((block) => block.id === '@2').text,
            after: 'second',
          },
        ],
      };
    if (content.includes('what happened to @2'))
      reply = {answer: '@2 was superseded. Use @2.1 for the current change.', edits: []};
    if (content.includes('show current @2.1 status'))
      reply = {answer: 'You rejected @2.1.', edits: []};
    if (content.includes('another proposal'))
      reply = {answer: 'Another proposal.', edits: [{before: 'second task', after: 'second step'}]};
    if (content.includes('which model are you'))
      reply = {answer: 'I am an AI language model.', edits: []};
    if (content.includes('give me ideas'))
      reply = {answer: '<script>alert("safe text")</script>\nTry a small prototype.', edits: []};
    if (content.includes('fix grammar in the whole note'))
      reply = {
        answer: 'Review the grammar corrections.',
        changes: JSON.parse(content)
          .blocks.filter((block) => /He go|She walk/.test(block.text))
          .map((block) => ({
            id: block.id,
            before: block.text,
            after: block.text.replaceAll('He go', 'He went').replaceAll('She walk', 'She walked'),
          })),
      };
    if (content.includes('chunk-proofread') || content.includes('chunk-cancel')) {
      await new Promise((resolve) => setTimeout(resolve, 300));
      const context = JSON.parse(content);
      reply = {
        answer: 'Suggested changes are ready to review.',
        changes: context.blocks
          .filter((block) => block.text.includes('He go'))
          .map((block) => ({id: block.id, before: 'He go', after: 'He goes'})),
      };
    }
    const context = payload.max_tokens ? {blocks: []} : JSON.parse(content);
    if (context.request === 'hi') reply = {answer: 'Hi! How can I help?', changes: []};
    // Makes the edits that the message lists, as JSON.
    if (context.request?.startsWith('edit '))
      reply = {answer: 'Done.', edits: JSON.parse(context.request.slice('edit '.length))};
    if (context.tool_results)
      reply = {answer: `Found ${context.tool_results[0].count} matches.`, changes: []};
    if (!reply.changes) {
      const blocks = context.blocks;
      const original = blocks.map((block) => block.text).join('');
      const texts = blocks.map((block) => block.text);
      if (reply.replacement !== undefined && blocks.length) {
        texts[0] = reply.replacement;
        texts.fill('', 1);
      } else {
        const starts = [];
        let cursor = 0;
        for (const block of blocks) {
          starts.push(cursor);
          cursor += block.text.length;
        }
        const edits = (reply.edits || [])
          .map((edit) => ({...edit, start: original.indexOf(edit.before)}))
          .sort((a, b) => b.start - a.start);
        for (const edit of edits) {
          if (edit.start < 0) throw new Error('Mock edit does not match the frozen blocks');
          const end = edit.start + edit.before.length;
          const first = starts.findLastIndex((start) => start <= edit.start);
          const last = starts.findLastIndex((start) => start < end);
          texts[first] =
            texts[first].slice(0, edit.start - starts[first]) +
            edit.after +
            texts[last].slice(end - starts[last]);
          for (let i = first + 1; i <= last; i++) texts[i] = '';
        }
      }
      reply = {
        answer: reply.answer,
        changes: blocks.flatMap((block, index) =>
          texts[index] === block.text
            ? []
            : [{id: block.id, before: block.text, after: texts[index]}],
        ),
      };
    }
    if (content.includes('boundaries-proofread')) {
      reply = {
        answer: 'Suggested changes are ready to review.',
        changes: context.blocks
          .filter((block) => /He go|She walk/.test(block.text))
          .map((block) => ({
            id: block.id,
            before: block.text,
            after: block.text
              .trim()
              .replaceAll('He go', 'He goes')
              .replaceAll('She walk', 'She walks'),
          })),
      };
    }
    if (content.includes('revision-fixture')) {
      reply = {
        answer: 'Suggested changes are ready to review.',
        changes: context.blocks.flatMap((block) => {
          const updated = block.text
            .replaceAll('first task', 'first actionable task')
            .replaceAll('other task', 'other actionable task')
            .replaceAll('I likes bezos daddy.', 'I like Amazon.');
          return updated === block.text ? [] : [{id: block.id, before: block.text, after: updated}];
        }),
      };
    }
    if (content.includes('keep my wording @3')) {
      reply = {
        answer: 'Kept your wording in that suggestion.',
        changes: [{id: '@3', before: 'Amazon', after: 'bezos daddy'}],
      };
    }
    if (content.includes('@3.1 keep original wording')) {
      const proposal = context.blocks.find((block) => block.id === '@3.1');
      const original = context.originals_read_only.find((block) => block.id === '@3.1');
      reply = {
        answer: 'Removed that suggestion.',
        changes: [{id: '@3.1', before: proposal.text, after: original.text}],
      };
    }
    if (content.includes('what happened to @3.1'))
      reply = {answer: 'You withdrew @3.1.', changes: []};
    if (content.includes('redo-structured @3')) {
      reply = context.validation_feedback
        ? {
            answer: 'Revised that suggestion.',
            changes: [{id: '@3', before: 'Amazon', after: 'bezos daddy'}],
          }
        : {
            answer: 'Revised that suggestion.',
            changes: [
              {
                id: 'b0_0',
                before: context.blocks[0].text,
                after: context.blocks[0].text,
              },
            ],
          };
    }
    if (content.includes('compact-anchor-retry')) {
      const block = context.blocks.find((block) => block.text.includes('He go'));
      reply = {
        answer: 'Suggested changes are ready to review.',
        changes: context.validation_feedback
          ? [
              {id: block.id, before: 'He go', after: 'He goes'},
              {id: block.id, before: 'She walk', after: 'She walks'},
            ]
          : [{id: block.id, before: 'This anchor does not exist.', after: 'He goes'}],
      };
    }
    if (content.includes('wrong-block-anchor')) {
      const target = context.blocks.find((block) => block.text.includes('He go'));
      const wrong = context.blocks.find((block) => block.id !== target.id);
      reply = {
        answer: 'Suggested changes are ready to review.',
        changes: [
          {
            id: context.validation_feedback?.anchor_error.matching_block_id || wrong.id,
            before: 'He go',
            after: 'He goes',
          },
        ],
      };
    }
    if (
      content.includes('auto-correct-twice') &&
      calls.filter((call) => call.messages.at(-1).content.includes('auto-correct-twice')).length < 3
    ) {
      response.setHeader('Content-Type', 'application/json');
      response.end(
        JSON.stringify({choices: [{message: {content: '{invalid JSON'}, finish_reason: 'stop'}]}),
      );
      return;
    }
    const retryKey = content.includes('single-retry-once')
      ? 'single-retry-once'
      : content.includes('multi-retry-once')
        ? 'multi-retry-once'
        : null;
    // Fail one section's request and both corrections. Parallel sections
    // would otherwise spread the failures across sections that recover.
    const sectionOf = (text) => {
      try {
        return JSON.parse(text).section;
      } catch {
        return undefined;
      }
    };
    const section = sectionOf(content);
    const malformed =
      retryKey &&
      (section ?? 1) === 1 &&
      calls.filter(
        (call) =>
          call.messages.at(-1).content.includes(retryKey) &&
          (sectionOf(call.messages.at(-1).content) ?? 1) === 1,
      ).length <= 3;
    response.setHeader('Content-Type', 'application/json');
    response.end(
      JSON.stringify({
        choices: [
          {
            message: {content: malformed ? '{invalid JSON' : JSON.stringify(reply)},
            finish_reason: 'stop',
          },
        ],
        usage: {prompt_tokens: 20, completion_tokens: 10, total_tokens: 30},
      }),
    );
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    url: `http://127.0.0.1:${server.address().port}/v1`,
    calls,
    routeCalls,
    capacityChecks,
    stop: () => new Promise((resolve) => server.close(resolve)),
  };
}
