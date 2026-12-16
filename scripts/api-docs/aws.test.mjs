import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { parse } from 'yaml';
import { officeAddress, parameters, verify } from './access.mjs';
import { assets } from './build.mjs';
import { bundle, checkContents, publish } from './publish.mjs';
import { contentType } from './serve.mjs';

const yaml = async path => parse(await readFile(new URL('../../' + path, import.meta.url), 'utf8'));
const site = await yaml('deploy/docs/site.yaml');
const properties = id => site.Resources[id].Properties;
const distribution = properties('Distribution').DistributionConfig;
const behavior = distribution.DefaultCacheBehavior;
const directory = await mkdtemp(join(tmpdir(), 'link-docs-release-'));
after(() => rm(directory, { recursive: true, force: true }));
const files = await bundle(directory);

test('one public IPv4 address is allowed, with no broad or forwarded IP fallback', () => {
    const example = '2026-12-16 · candidate\r\n1.1.1.1/32\r\n';
    assert.equal(officeAddress(example), '1.1.1.1/32');
    for (const value of ['', '0.0.0.0/0', '10.1.2.3/32', '1.1.1.1/24', '192.168.1.1/32', example + '8.8.8.8/32', '1.1.1.1/32,8.8.8.8/32']) {
        assert.throws(() => parameters(value, 'office'));
    }
    assert.deepEqual(parameters(example, 'office'), [
        { ParameterKey: 'OfficeIpv4', ParameterValue: '1.1.1.1/32' },
        { ParameterKey: 'Access', ParameterValue: 'office' },
    ]);
    const closed = parameters(example, 'closed', 'team@example.invalid');
    assert.equal(closed.find(p => p.ParameterKey === 'OfficeIpv4').ParameterValue, '192.0.2.1/32');
    assert.equal(closed.find(p => p.ParameterKey === 'AlertEmail').ParameterValue, 'team@example.invalid');
    assert.throws(() => parameters('', 'closed', 'invalid'));
    assert.equal(site.Parameters.Access.Default, 'closed');
    assert.equal(site.Parameters.OfficeIpv4.NoEcho, true);
    assert.equal(site.Parameters.OfficeIpv4.Type, 'String');
    assert.equal(site.Parameters.AuthorizationHash, undefined);
    assert.deepEqual(properties('Office').Addresses['Fn::If'], ['OpenToOffice', [{ Ref: 'OfficeIpv4' }], []]);
    assert.deepEqual(distribution.WebACLId, { 'Fn::GetAtt': ['Firewall', 'Arn'] });
    const { DefaultAction, Rules } = properties('Firewall');
    assert.deepEqual(DefaultAction, { Block: {} });
    assert.equal(Rules.length, 2);
    assert.ok(Rules[0].Priority < Rules[1].Priority);
    assert.deepEqual(Rules[0].Action, { Block: {} });
    assert.deepEqual(Rules[0].Statement.RateBasedStatement, { AggregateKeyType: 'IP', EvaluationWindowSec: 300, Limit: 2000 });
    assert.deepEqual(Rules[1].Action, { Allow: {} });
    assert.deepEqual(Rules[1].Statement, { IPSetReferenceStatement: { Arn: { 'Fn::GetAtt': ['Office', 'Arn'] } } });
});

test('only the monthly docs budget can signal closure, and the role can only change the docs IP set', () => {
    const { Budget, NotificationsWithSubscribers: notices } = properties('DocsBudget');
    assert.equal(Budget.TimeUnit, 'MONTHLY');
    assert.deepEqual(Budget.BudgetLimit, { Amount: 1, Unit: 'USD' });
    assert.deepEqual(Budget.FilterExpression.And[0].Tags,
        { Key: 'aws:cloudformation:stack-name', Values: [{ Ref: 'AWS::StackName' }] });
    assert.deepEqual(Budget.FilterExpression.And[1].Not.Dimensions, { Key: 'RECORD_TYPE', Values: ['Credit', 'Refund'] });
    assert.deepEqual(notices.map(n => n.Notification), [0.5, 1].map(Threshold => ({
        NotificationType: 'ACTUAL', ComparisonOperator: 'GREATER_THAN', ThresholdType: 'ABSOLUTE_VALUE', Threshold,
    })));
    assert.equal(site.Parameters.AlertEmail.NoEcho, true);
    assert.deepEqual(notices.map(n => n.Subscribers.map(s => s.SubscriptionType)), [['EMAIL'], ['EMAIL', 'SNS']]);
    assert.equal(notices[1].Subscribers[1].Address.Ref, 'CloseTopic');
    const [policy] = properties('CloseTopicPolicy').PolicyDocument.Statement;
    assert.equal(policy.Principal.Service, 'budgets.amazonaws.com');
    assert.equal(policy.Condition.StringEquals['aws:SourceAccount'].Ref, 'AWS::AccountId');
    const budgetArn = policy.Condition.StringEquals['aws:SourceArn'];
    assert.ok(budgetArn['Fn::Sub'].endsWith('/' + Budget.BudgetName['Fn::Sub']));
    assert.equal(properties('AllowTopic').SourceArn.Ref, 'CloseTopic');
    assert.equal(properties('CloseSubscription').TopicArn.Ref, 'CloseTopic');
    const statements = properties('CloseRole').Policies[0].PolicyDocument.Statement;
    assert.deepEqual(statements.flatMap(s => s.Action), [
        'budgets:ViewBudget', 'wafv2:GetIPSet', 'wafv2:UpdateIPSet', 'logs:CreateLogStream', 'logs:PutLogEvents',
    ]);
    assert.deepEqual(statements[0].Resource, budgetArn);
    assert.deepEqual(statements[1].Resource, { 'Fn::GetAtt': ['Office', 'Arn'] });
});

test('the deployed Lambda code rechecks actual cost and safely handles stale, duplicate and unrelated events', () => {
    execFileSync(process.platform === 'win32' ? 'python' : 'python3', ['-B', 'test_close.py'], {
        cwd: import.meta.dirname,
        input: properties('CloseFunction').Code.ZipFile,
    });
});

test('private origin, signed reads, no caching and FREE subscription are bound to this distribution', () => {
    assert.deepEqual(Object.values(properties('Bucket').PublicAccessBlockConfiguration), [true, true, true, true]);
    assert.equal(properties('OriginAccess').OriginAccessControlConfig.SigningBehavior, 'always');
    assert.equal(distribution.Origins[0].OriginAccessControlId.Ref, 'OriginAccess');
    assert.equal(distribution.Origins[0].OriginPath, '/site');
    const [allow, deny] = properties('BucketPolicy').PolicyDocument.Statement;
    assert.deepEqual(allow.Principal, { Service: 'cloudfront.amazonaws.com' });
    assert.equal(allow.Action, 's3:GetObject');
    assert.equal(deny.Effect, 'Deny');
    assert.deepEqual(deny.Condition.StringNotEquals, allow.Condition.StringEquals);
    assert.deepEqual(properties('Plan').ResourceArns[0], allow.Condition.StringEquals['AWS:SourceArn']);
    assert.deepEqual(properties('Plan').ResourceArns[1], distribution.WebACLId);
    assert.equal(properties('Plan').PlanTier, 'FREE');
    assert.equal(behavior.ViewerProtocolPolicy, 'https-only');
    assert.deepEqual(behavior.AllowedMethods, ['GET', 'HEAD']);
    assert.equal(behavior.CachePolicyId, '4135ea2d-6df8-44a3-9df3-4b5a84be39ad');
    assert.equal(distribution.CacheBehaviors, undefined);
    assert.equal(behavior.ResponseHeadersPolicyId, undefined);
    assert.deepEqual(behavior.FunctionAssociations, ['Viewer', 'Headers'].map((name, i) => ({
        EventType: i ? 'viewer-response' : 'viewer-request', FunctionARN: { 'Fn::GetAtt': [name, 'FunctionARN'] },
    })));
});

test('viewer serves only docs without a login and strips any Authorization header before the origin', () => {
    const handler = runInNewContext(properties('Viewer').FunctionCode + '\nhandler');
    const visit = (uri, headers = {}) => handler({ request: { uri, headers } });
    for (const name of ['', ...assets]) {
        for (const headers of [{}, { authorization: { value: 'Basic unused' } }]) {
            const allowed = visit('/' + name, headers);
            assert.equal(allowed.uri, '/' + (name || 'index.html'));
            assert.ok(!('authorization' in allowed.headers));
        }
    }
    for (const path of ['/.env', '/site/index.html', '/api', '/%2e%2e/secret', '/console.html', '/pilot/healthz']) {
        assert.equal(visit(path).statusCode, 404);
        assert.equal(visit(path).headers['cache-control'].value, 'no-store');
    }
});

test('post-deployment checks detect blocked access, changed files and redirects without contacting AWS', async () => {
    const domain = 'dexample.cloudfront.net';
    const denied = async () => new Response(null, { status: 403 });
    await verify(domain, 'blocked', denied);
    await assert.rejects(verify(domain, 'office', denied));
    await assert.rejects(verify(domain, 'office', async () => new Response(null, { status: 401 })));
    await assert.rejects(verify('example.com', 'office', denied));
    const secure = runInNewContext(properties('Headers').FunctionCode + '\nhandler');
    const { headers } = secure({ response: { headers: {
        'cache-control': { value: 'public' }, 'content-type': { value: 'text/html' },
    } } });
    assert.equal(headers['content-type'].value, 'text/html');
    assert.equal(headers['x-content-type-options'].value, 'nosniff');
    assert.equal(headers['x-frame-options'].value, 'DENY');
    assert.equal(headers['referrer-policy'].value, 'no-referrer');
    assert.equal(headers['strict-transport-security'].value, 'max-age=31536000');
    assert.match(headers['content-security-policy'].value, /frame-ancestors 'none'/);
    let corrupt = false;
    const office = async (url, options) => {
        assert.equal(options.redirect, 'error');
        assert.equal(options.headers, undefined);
        const file = new URL(url).pathname.slice(1) || 'index.html';
        return new Response(corrupt ? 'changed' : await readFile(join(directory, file)), { headers: {
            'cache-control': headers['cache-control'].value,
            'content-security-policy': headers['content-security-policy'].value,
        } });
    };
    await verify(domain, 'office', office, directory);
    await assert.rejects(verify(domain, 'blocked', office));
    corrupt = true;
    await assert.rejects(verify(domain, 'office', office, directory));
});

test('publishing accepts placeholder tokens and rejects secret-like values without printing them', () => {
    const check = text => checkContents('spec.js', Buffer.from(text));
    check('{"controller_token":"' + 'b'.repeat(64) + '"}');
    for (const value of ['0123456789abcdef'.repeat(4), 'Bearer ' + 'x'.repeat(32), 'Basic ' + 'a'.repeat(32),
        'ASIA' + '0'.repeat(16), 'eyJ' + 'a'.repeat(20) + '.' + 'b'.repeat(16) + '.' + 'c'.repeat(16)]) {
        assert.throws(() => check(value), error => error.message === '게시 전 파일 내용을 확인하세요. spec.js');
    }
});

test('stale files stop the build without uploading or deleting them', async t => {
    const extra = await mkdtemp(join(tmpdir(), 'link-docs-extra-'));
    t.after(() => rm(extra, { recursive: true, force: true }));
    const file = join(extra, 'private.txt');
    await writeFile(file, 'private');
    await assert.rejects(bundle(extra));
    assert.equal(await readFile(file, 'utf8'), 'private');
});

test('publisher checks account, stack, plan and each S3 checksum before reporting success', () => {
    const account = '0'.repeat(12);
    const config = { PlanStatus: 'ACTIVE', PlanTier: 'FREE', Access: 'office', BucketName: 'uneekor-link-docs-bucket-example' };
    const stack = { StackName: 'uneekor-link-docs', StackStatus: 'CREATE_COMPLETE',
        StackId: 'arn:aws:cloudformation:us-east-1:' + account + ':stack/uneekor-link-docs/example' };
    const keys = [];
    let corrupt = false;
    function aws(service, action, ...args) {
        if (action === 'get-caller-identity') return { Account: account };
        if (action === 'describe-stacks') return { Stacks: [{ ...stack, Outputs: Object.entries(config)
            .map(([OutputKey, OutputValue]) => ({ OutputKey, OutputValue })) }] };
        const field = flag => args[args.indexOf(flag) + 1];
        assert.equal(service + ' ' + action, 's3api put-object');
        const key = field('--key');
        assert.ok(key.startsWith('site/'));
        keys.push(key.slice(5));
        assert.equal(field('--content-type'), contentType(key));
        assert.equal(field('--cache-control'), 'no-store');
        assert.equal(field('--expected-bucket-owner'), account);
        return { ChecksumSHA256: corrupt ? '' : field('--checksum-sha256') };
    }
    assert.throws(() => publish(files, '1'.repeat(12), aws));
    for (const [field, invalid] of Object.entries({ PlanStatus: 'FAILED', PlanTier: 'PRO', Access: 'closed', BucketName: 'other' })) {
        const previous = config[field];
        config[field] = invalid;
        assert.throws(() => publish(files, account, aws));
        config[field] = previous;
    }
    stack.StackStatus = 'UPDATE_ROLLBACK_COMPLETE';
    assert.throws(() => publish(files, account, aws));
    assert.equal(keys.length, 0);
    stack.StackStatus = 'UPDATE_COMPLETE';
    assert.throws(() => publish(files, account, aws, true));
    config.Access = 'closed';
    config.PlanTier = 'PRO';
    assert.throws(() => publish(files, account, aws, true));
    assert.equal(keys.length, 0);
    config.PlanTier = 'FREE';
    publish(files, account, aws, true);
    assert.deepEqual(keys.toSorted(), assets.toSorted());
    keys.length = 0;
    config.Access = 'office';
    publish(files, account, aws);
    assert.equal(keys.at(-1), 'index.html');
    assert.deepEqual(keys.toSorted(), assets.toSorted());
    corrupt = true;
    assert.throws(() => publish(files, account, aws), /체크섬/);
});

test('main workflow requires opt-in and scoped OIDC, with no IAM or CloudFront mutation', async () => {
    const workflow = await yaml('.github/workflows/link-api-docs.yml');
    assert.deepEqual(workflow.on.push.branches, ['main']);
    assert.equal(workflow.jobs.docs.if, "github.ref == 'refs/heads/main'");
    const steps = workflow.jobs.docs.steps;
    assert.ok(steps.findIndex(s => s.run?.startsWith('npm test')) > 0);
    assert.deepEqual(workflow.permissions, { contents: 'read' });
    assert.equal(workflow.jobs.docs.permissions, undefined);
    assert.equal(workflow.jobs.publish.needs, 'docs');
    assert.equal(workflow.jobs.publish.if, "github.ref == 'refs/heads/main' && vars.LINK_DOCS_PUBLISH == 'true'");
    assert.equal(workflow.jobs.publish.permissions['id-token'], 'write');
    const iam = await yaml('deploy/docs/github.yaml');
    const role = iam.Resources.Publisher.Properties;
    assert.equal(role.AssumeRolePolicyDocument.Statement[0].Condition.StringEquals['token.actions.githubusercontent.com:sub'].Ref, 'Subject');
    const subject = new RegExp('^' + iam.Parameters.Subject.AllowedPattern + '$');
    assert.match('repo:org@10/docs@20:ref:refs/heads/main', subject);
    assert.doesNotMatch('repo:org/docs:ref:refs/heads/feature', subject);
    assert.deepEqual(role.Policies[0].PolicyDocument.Statement.map(s => s.Action), ['cloudformation:DescribeStacks', 's3:PutObject']);
});
