"""Execute the CloudFormation inline Lambda with in-memory clients and no AWS credentials."""
import os
import sys
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
from unittest.mock import Mock, patch

stack = 'uneekor-link-docs'
account = '0' * 12
region = 'us-east-1'
topic = f'arn:aws:sns:{region}:{account}:docs'
office = f'arn:aws:wafv2:{region}:{account}:global/ipset/docs/example'
context = SimpleNamespace(invoked_function_arn=f'arn:aws:lambda:{region}:{account}:function:test')
budgets, waf = Mock(), Mock()
clients = {'budgets': budgets, 'wafv2': waf}
scope = {}
with patch.dict(sys.modules, boto3=SimpleNamespace(client=clients.__getitem__)):
    exec(compile(sys.stdin.read(), 'index.py', 'exec'), scope)
os.environ.update(STACK=stack, TOPIC=topic, OFFICE=office)
handler = scope['handler']
now = datetime.now(timezone.utc)
sns = {'TopicArn': topic, 'Timestamp': now.isoformat(), 'Message': 'Over $999'}
event = {'Records': [{'EventSource': 'aws:sns', 'Sns': sns}]}
tag = {'Key': 'aws:cloudformation:stack-name', 'Values': [stack]}
actual = {'Amount': '0.50', 'Unit': 'USD'}
budget = {'BudgetType': 'COST', 'TimeUnit': 'MONTHLY', 'FilterExpression': {'And': [{'Tags': tag}]},
          'CalculatedSpend': {'ActualSpend': actual}}
budgets.describe_budget.return_value = {'Budget': budget}
ip_set = {'ARN': office, 'Addresses': ['192.0.2.1/32']}
waf.get_ip_set.return_value = {'IPSet': ip_set, 'LockToken': 'current'}

def rejects():
    try:
        handler(event, context)
    except ValueError:
        return
    raise AssertionError('Invalid configuration accepted')

assert handler({}, context) == 'ignored'
for other in (topic + '-other', topic.replace(account, '1' * 12), topic.replace(region, 'ap-northeast-2')):
    with patch.dict(sns, TopicArn=other):
        assert handler(event, context) == 'ignored'
with patch.dict(sns, Timestamp=(now.replace(day=1) - timedelta(days=1)).isoformat()):
    assert handler(event, context) == 'stale'
budgets.describe_budget.assert_not_called()
assert handler(event, context) == 'below'
budgets.describe_budget.assert_called_once_with(AccountId=account, BudgetName=stack+'-monthly', ShowFilterExpression=True)
actual['Amount'] = '1.01'
with patch.dict(actual, Unit='EUR'):
    assert handler(event, context) == 'below'
with patch.dict(tag, Values=['unrelated']):
    rejects()
with patch.dict(budget, FilterExpression={}):
    rejects()
with patch.dict(os.environ, OFFICE=office.replace(region, 'ap-northeast-2')):
    rejects()
waf.get_ip_set.assert_not_called()
with patch.dict(ip_set, ARN=office+'-other'):
    rejects()
waf.update_ip_set.assert_not_called()
assert handler(event, context) == 'closed'
waf.update_ip_set.assert_called_once_with(Name='docs', Id='example', Scope='CLOUDFRONT',
                                         LockToken='current', Addresses=[])
ip_set['Addresses'] = []
assert handler(event, context) == 'closed'
waf.update_ip_set.assert_called_once()
