import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { OwnerDeletionBoundary } from '../../security/OwnerDeletionContext';
import { createOwnerDeletionScope } from '../../security/accountDeletionOwnerScope';
import { auditStagingConsentEndpoint } from '../../api/stagingConsentEndpointAudit';
import StagingConsentEndpointAuditPanel from './StagingConsentEndpointAuditPanel';

vi.mock('../../api/reflectRailwayService', () => ({
  railwayAiEnabled: true
}));
vi.mock('../../api/stagingConsentEndpointAudit', () => ({
  auditStagingConsentEndpoint: vi.fn()
}));
beforeEach(() => vi.clearAllMocks());

test('manual-only consent route QA performs no calls on mount', () => {
  render(<StagingConsentEndpointAuditPanel userId="synthetic-owner"/>);
  expect(screen.getByRole('button', { name: 'Проверить API разрешений' }))
    .toBeEnabled();
  expect(auditStagingConsentEndpoint).not.toHaveBeenCalled();
  expect(screen.getByText(/Новые разрешения не создаются/))
    .toBeInTheDocument();
});

test('reports PASS 4/4 only when full security sequence is verified', async () => {
  auditStagingConsentEndpoint.mockResolvedValue({ status: 'verified', checks: 4 });
  render(<StagingConsentEndpointAuditPanel userId="synthetic-owner"/>);
  fireEvent.click(screen.getByRole('button', { name: 'Проверить API разрешений' }));
  expect(await screen.findByText(/PASS 4\/4/)).toBeInTheDocument();
  expect(auditStagingConsentEndpoint).toHaveBeenCalledTimes(1);
});

test('partial or malformed result never reports PASS', async () => {
  auditStagingConsentEndpoint.mockResolvedValue({ status: 'verified', checks: 3 });
  render(<StagingConsentEndpointAuditPanel userId="synthetic-owner"/>);
  fireEvent.click(screen.getByRole('button', { name: 'Проверить API разрешений' }));
  expect(await screen.findByRole('alert'))
    .toHaveTextContent('consent-audit-unavailable');
  expect(screen.queryByText(/PASS 4\/4/)).not.toBeInTheDocument();
});

test('server refusal shows only allowlisted diagnostic code', async () => {
  auditStagingConsentEndpoint.mockRejectedValue(new Error('permission-denied'));
  render(<StagingConsentEndpointAuditPanel userId="synthetic-owner"/>);
  fireEvent.click(screen.getByRole('button', { name: 'Проверить API разрешений' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('permission-denied');
});

test('redacts unexpected private errors and switches owners safely', async () => {
  auditStagingConsentEndpoint.mockRejectedValue(new Error('SENSITIVE PRIVATE MESSAGE'));
  const view = render(<StagingConsentEndpointAuditPanel userId="account-A"/>);
  fireEvent.click(screen.getByRole('button', { name: 'Проверить API разрешений' }));
  expect(await screen.findByRole('alert'))
    .toHaveTextContent('consent-audit-unavailable');
  expect(screen.getByRole('alert')).not.toHaveTextContent('SENSITIVE PRIVATE MESSAGE');
  view.rerender(<StagingConsentEndpointAuditPanel userId="account-B"/>);
  await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
});

test('unsigned/anonymous UI cannot run the probe', () => {
  render(<StagingConsentEndpointAuditPanel userId={null}/>);
  expect(screen.getByRole('button', { name: 'Проверить API разрешений' }))
    .toBeDisabled();
  expect(auditStagingConsentEndpoint).not.toHaveBeenCalled();
});


test('C1 manual consent QA holds owner fence and suppresses stale PASS',async()=>{
  const owner='synthetic-owner',scope=createOwnerDeletionScope(owner);
  let finish,check,drain,drained=false;
  auditStagingConsentEndpoint.mockImplementationOnce(options=>{
    check=options.assertCurrent;check();
    return new Promise(resolve=>{finish=resolve;});
  });
  render(<OwnerDeletionBoundary scope={scope} ownerUid={owner}>
    <StagingConsentEndpointAuditPanel userId={owner}/>
  </OwnerDeletionBoundary>);
  fireEvent.click(screen.getByRole('button',{name:'Проверить API разрешений'}));
  await waitFor(()=>expect(auditStagingConsentEndpoint).toHaveBeenCalledOnce());
  await act(async()=>{drain=scope.sealAndDrain(owner).then(()=>{drained=true;});});
  expect(drained).toBe(false);
  expect(check).toThrow('account-admission-blocked');
  await act(async()=>{finish({status:'verified',checks:4});await drain;});
  expect(drained).toBe(true);
  expect(screen.queryByText(/PASS 4\/4/)).not.toBeInTheDocument();
});
