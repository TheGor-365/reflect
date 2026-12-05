import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { OwnerDeletionBoundary } from '../../security/OwnerDeletionContext';
import { createOwnerDeletionScope } from '../../security/accountDeletionOwnerScope';
import { auditStagingAuthAppCheck } from '../../api/stagingSecurityAudit';
import StagingSecurityAuditPanel from './StagingSecurityAuditPanel';

vi.mock('../../api/reflectRailwayService', () => ({
  railwayAiEnabled: true
}));
vi.mock('../../api/stagingSecurityAudit', () => ({
  auditStagingAuthAppCheck: vi.fn()
}));

beforeEach(() => {
  vi.clearAllMocks();
});

test('manual audit never calls API on initial render', () => {
  render(<StagingSecurityAuditPanel userId="synthetic-owner"/>);
  expect(screen.getByRole('button', { name: 'Проверить Auth и App Check' }))
    .toBeEnabled();
  expect(auditStagingAuthAppCheck).not.toHaveBeenCalled();
  expect(screen.getByText(/не читает истории|чтение истории моделью остаются выключены/))
    .toBeInTheDocument();
});

test('three checks are shown only after verified server response', async () => {
  auditStagingAuthAppCheck.mockResolvedValue({
    status: 'verified', checks: 3, readiness: 'ready'
  });
  render(<StagingSecurityAuditPanel userId="synthetic-owner"/>);
  fireEvent.click(screen.getByRole('button', { name: 'Проверить Auth и App Check' }));
  expect(await screen.findByText(/PASS 3\/3/)).toBeInTheDocument();
  expect(screen.getByText(/PASS 3\/3/)).toHaveTextContent('ready');
  expect(auditStagingAuthAppCheck).toHaveBeenCalledTimes(1);
  expect(auditStagingAuthAppCheck).toHaveBeenCalledWith({expectedOwner:'synthetic-owner',assertCurrent:expect.any(Function)});
});

test('rejected replay or denied account never emits false pass', async () => {
  auditStagingAuthAppCheck.mockRejectedValue(new Error('permission-denied'));
  render(<StagingSecurityAuditPanel userId="synthetic-owner"/>);
  fireEvent.click(screen.getByRole('button', { name: 'Проверить Auth и App Check' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('permission-denied');
  expect(screen.queryByText(/PASS 3\/3/)).not.toBeInTheDocument();
});

test('unknown errors are redacted; no private message in UI', async () => {
  auditStagingAuthAppCheck.mockRejectedValue(new Error('DO_NOT_SURFACE_PII'));
  render(<StagingSecurityAuditPanel userId="synthetic-owner"/>);
  fireEvent.click(screen.getByRole('button', { name: 'Проверить Auth и App Check' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('security-audit-unavailable');
  expect(screen.getByRole('alert')).not.toHaveTextContent('DO_NOT_SURFACE_PII');
});

test('switching accounts clears prior successful result', async () => {
  auditStagingAuthAppCheck.mockResolvedValue({
    status: 'verified', checks: 3, readiness: 'outbound-disabled'
  });
  const view = render(<StagingSecurityAuditPanel userId="owner-A"/>);
  fireEvent.click(screen.getByRole('button', { name: 'Проверить Auth и App Check' }));
  expect(await screen.findByText(/PASS 3\/3/)).toBeInTheDocument();
  view.rerender(<StagingSecurityAuditPanel userId="owner-B"/>);
  await waitFor(() => expect(screen.queryByText(/PASS 3\/3/)).not.toBeInTheDocument());
  expect(auditStagingAuthAppCheck).toHaveBeenCalledTimes(1);
});


test('C1 security audit holds owner fence and suppresses stale PASS',async()=>{
  const owner='synthetic-owner',scope=createOwnerDeletionScope(owner);
  let finish,check,drain,drained=false;
  auditStagingAuthAppCheck.mockImplementationOnce(options=>{
    check=options.assertCurrent;check();
    return new Promise(resolve=>{finish=resolve;});
  });
  render(<OwnerDeletionBoundary scope={scope} ownerUid={owner}>
    <StagingSecurityAuditPanel userId={owner}/>
  </OwnerDeletionBoundary>);
  fireEvent.click(screen.getByRole('button',{name:'Проверить Auth и App Check'}));
  await waitFor(()=>expect(auditStagingAuthAppCheck).toHaveBeenCalledOnce());
  await act(async()=>{drain=scope.sealAndDrain(owner).then(()=>{drained=true;});});
  expect(drained).toBe(false);
  expect(check).toThrow('account-admission-blocked');
  await act(async()=>{finish({status:'verified',checks:3,readiness:'ready'});await drain;});
  expect(drained).toBe(true);
  expect(screen.queryByText(/PASS 3\/3/)).not.toBeInTheDocument();
});
