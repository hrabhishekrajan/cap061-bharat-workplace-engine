'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const COLLECTIONS = ['users', 'sessions', 'documents', 'drafts', 'kpis', 'tasks', 'shipments', 'safety', 'compliance', 'guilds', 'updates', 'audit'];

function seed() {
  return {
    users: [],
    sessions: {},
    documents: [],
    drafts: [],
    kpis: [],
    tasks: [
      { id: 1, name: 'Review vendor quality audit', detail: 'Sourcing · Batch #402', owner: 'Priya Sharma', initials: 'PS', due: 'Today, 4:00 PM', priority: 'High', status: 'Review' },
      { id: 2, name: 'Complete floor safety walkthrough', detail: 'Pune Factory · Shift B', owner: 'Arjun Mehta', initials: 'AM', due: 'Today, 5:30 PM', priority: 'High', status: 'In progress' },
      { id: 3, name: 'Reconcile inbound shipment documents', detail: 'Logistics · PO-7841', owner: 'Neha Kapoor', initials: 'NK', due: '12 Nov', priority: 'Medium', status: 'Open' },
      { id: 4, name: 'Publish weekly operations summary', detail: 'Operations · Week 46', owner: 'Rohan Das', initials: 'RD', due: '13 Nov', priority: 'Low', status: 'Open' },
      { id: 5, name: 'Verify training acknowledgement', detail: 'HR Compliance · Mumbai HQ', owner: 'Kavya Iyer', initials: 'KI', due: '14 Nov', priority: 'Medium', status: 'In progress' },
      { id: 6, name: 'Close corrective action: exit signage', detail: 'Safety · Pune Factory', owner: 'Arjun Mehta', initials: 'AM', due: 'Overdue · 10 Nov', priority: 'High', status: 'Open' }
    ],
    updates: [
      { author: 'Abhishek Rajan', initials: 'AR', text: 'Factory floor inspection completed. Batch #402 passed quality check with 0 defects.', time: '12:10 PM', channel: 'Operations' },
      { author: 'Priya Sharma', initials: 'PS', text: 'Vendor documents received for PO-7841; review is in progress.', time: '11:42 AM', channel: 'Logistics' },
      { author: 'Safety Desk', initials: 'SD', text: 'PPE spot check completed at Pune site. Compliance measured at 99%.', time: '10:18 AM', channel: 'Safety' },
      { author: 'HR Ops', initials: 'HR', text: 'POSH refresher acknowledgement received from the Mumbai team.', time: '09:35 AM', channel: 'Compliance' }
    ],
    shipments: [
      { id: 'SHP-24081', vendor: 'Aranya Textiles', route: 'Surat → Pune Factory', eta: '12 Nov · 10:30 AM', qty: '1,240 units', status: 'In transit' },
      { id: 'SHP-24079', vendor: 'Eastern Looms', route: 'Kolkata → Mumbai HQ', eta: '12 Nov · 2:00 PM', qty: '860 units', status: 'In transit' },
      { id: 'SHP-24073', vendor: 'Narmada Packaging', route: 'Indore → Pune Factory', eta: '11 Nov · 9:00 AM', qty: '3,200 cartons', status: 'Delayed' }
    ],
    safety: [
      { id: 'SAFE-0182', name: 'Emergency exit signage partially obstructed', site: 'Pune Factory', reported: '10 Nov, 3:20 PM', owner: 'Arjun Mehta', risk: 'Medium', status: 'Open' },
      { id: 'SAFE-0181', name: 'Replace worn anti-slip mat at packing line', site: 'Pune Factory', reported: '09 Nov, 11:05 AM', owner: 'Maya Nair', risk: 'Low', status: 'In progress' },
      { id: 'SAFE-0178', name: 'Guardrail inspection completed', site: 'Mumbai Warehouse', reported: '08 Nov, 9:40 AM', owner: 'Sahil Rao', risk: 'Low', status: 'Resolved' }
    ],
    compliance: [
      { control: 'POSH awareness & acknowledgement', owner: 'HR Operations', due: '14 Nov 2026', coverage: '94.2%', status: 'In progress' },
      { control: 'Vendor data handling review', owner: 'Procurement', due: '11 Nov 2026', coverage: '87.5%', status: 'Review' },
      { control: 'Workplace safety induction', owner: 'Site Operations', due: '18 Nov 2026', coverage: '99.1%', status: 'On track' },
      { control: 'Access review · shared workspaces', owner: 'IT Administration', due: '22 Nov 2026', coverage: '100%', status: 'On track' },
      { control: 'Record retention schedule review', owner: 'Legal Operations', due: '28 Nov 2026', coverage: '92.0%', status: 'On track' }
    ],
    guilds: [
      { name: 'Operations Circle', members: 12, topic: 'Peer learning · Operations', color: 'var(--green-soft)', icon: '◉' },
      { name: 'People & Culture', members: 9, topic: 'Mentorship · Workplace wellbeing', color: 'var(--purple-soft)', icon: '◎' },
      { name: 'Supply Network Guild', members: 14, topic: 'Problem-solving · Logistics', color: 'var(--blue-soft)', icon: '▤' }
    ],
    connectorState: {},
    audit: [],
    meta: { createdAt: new Date().toISOString(), version: 1 }
  };
}

class Store {
  constructor(dataDir) {
    this.dataDir = dataDir;
    this.file = path.join(dataDir, 'bwe-store.json');
    this.data = null;
  }

  load() {
    fs.mkdirSync(this.dataDir, { recursive: true });
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      this.data = Object.assign(seed(), raw);
      for (const c of COLLECTIONS) if (!Array.isArray(this.data[c]) && typeof this.data[c] !== 'object') this.data[c] = seed()[c];
    } catch (e) {
      this.data = seed();
      this.save();
    }
    return this.data;
  }

  save() {
    const tmp = this.file + '.tmp-' + crypto.randomBytes(4).toString('hex');
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 1));
    fs.renameSync(tmp, this.file);
  }

  reload() {
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      this.data = Object.assign(seed(), raw);
    } catch (e) { /* keep in-memory copy */ }
    return this.data;
  }

  nextId(collection) {
    const nums = this.data[collection].map(x => Number(x.id)).filter(Number.isFinite);
    return nums.length ? Math.max(...nums) + 1 : 1;
  }

  reset() {
    this.data = seed();
    this.save();
    return this.data;
  }
}

module.exports = { Store, COLLECTIONS, seed };
