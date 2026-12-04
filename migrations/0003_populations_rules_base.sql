-- TASK-70.20: built-in population `all`, built-in base species Wildtype, population rules and priority.

-- The base species: every allele A (0). It cannot go extinct; visitors see it on any failure.
ALTER TABLE species ADD COLUMN base INTEGER NOT NULL DEFAULT 0;

-- Who belongs to a population: JSON {"device": ["mobile"], "country": ["DE"]}, conditions joined by AND.
-- The Breeder takes the first matching population by priority (lower first); `all` matches everyone and comes last.
ALTER TABLE populations ADD COLUMN rule TEXT NOT NULL DEFAULT '{}';
ALTER TABLE populations ADD COLUMN priority INTEGER NOT NULL DEFAULT 100;

-- The single population of the first POC, `default`, becomes `all`.
INSERT INTO populations (id, name, version, created_at)
  SELECT 'all', name, version, created_at FROM populations
  WHERE id = 'default' AND NOT EXISTS (SELECT 1 FROM populations WHERE id = 'all');
UPDATE distributions SET population_id = 'all' WHERE population_id = 'default';
UPDATE history SET population_id = 'all' WHERE population_id = 'default';
DELETE FROM populations WHERE id = 'default';
INSERT OR IGNORE INTO populations (id, name) VALUES ('all', 'All visitors');
UPDATE populations SET name = 'All visitors', rule = '{}', priority = 1000000 WHERE id = 'all';

-- The oldest live species with every live gene at allele 0 becomes Wildtype (it keeps its id, so its statistics stay);
-- without one, a new species `wildtype` is created.
UPDATE species SET base = 1, name = 'Wildtype' WHERE id = (
  SELECT s.id FROM species s
  WHERE s.extinct_at IS NULL AND NOT EXISTS (
    SELECT 1 FROM species_alleles sa JOIN genes g ON g.name = sa.gene AND g.removed_at IS NULL
    WHERE sa.species_id = s.id AND sa.allele <> 0)
  ORDER BY s.created_at, s.id LIMIT 1);
INSERT INTO species (id, name, base)
  SELECT 'wildtype', 'Wildtype', 1 WHERE NOT EXISTS (SELECT 1 FROM species WHERE base = 1);
INSERT OR IGNORE INTO species_alleles (species_id, gene, allele)
  SELECT 'wildtype', name, 0 FROM genes WHERE removed_at IS NULL AND EXISTS (SELECT 1 FROM species WHERE id = 'wildtype');
UPDATE species SET approved_at = COALESCE(approved_at, datetime('now')), approved_by = COALESCE(approved_by, 'migration'),
  extinct_at = NULL WHERE base = 1;
CREATE UNIQUE INDEX species_single_base ON species(base) WHERE base = 1;

-- Wildtype is always a member of `all`; an empty `all` gives it the whole traffic.
INSERT OR IGNORE INTO distributions (population_id, species_id, share_bp)
  SELECT 'all', id, CASE WHEN EXISTS (SELECT 1 FROM distributions WHERE population_id = 'all') THEN 0 ELSE 10000 END
  FROM species WHERE base = 1;
UPDATE populations SET version = version + 1 WHERE id = 'all';
INSERT INTO history (actor, event, species_id, detail)
  SELECT 'migration', 'species.base', id, '{"name":"Wildtype"}' FROM species WHERE base = 1;
