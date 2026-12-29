import { BETBURGER, SPORTSBOOK, PHASE1, PHASE2, TRACKER } from '../../../shared/projects.mjs';
import { Icon } from './Workspace.jsx';

const details = {
  [BETBURGER]: ['API monitoring', 'Track live opportunities, API delivery and polling performance. Review reports and spot checks.'],
  [SPORTSBOOK]: ['Odds monitoring', 'Compare FanDuel and Stake prices, check sportsbook coverage and review alerts.'],
  [PHASE1]: ['Main lines', 'Find different NBA player points lines. See the relevant side and both posted prices.'],
  [TRACKER]: ['Paper betting', 'Follow simulated entries through tip-off and settlement. Compare closing value, profit and ROI.'],
  [PHASE2]: ['Line movements', 'Track FanDuel moves, compare alternative lines and review estimated value and alerts.'],
};

export default function Projects({ allowed }) {
  return <>
    <h1>Projects</h1>
    {allowed.length ? <>
      <p>Choose a monitoring project to open.</p>
      <div className="project-grid">
        {allowed.map(p => {
          const [category, description] = details[p.id];
          return <a key={p.id} href={p.home} className="project-card" data-project={p.id} aria-label={p.label}>
            <div className="project-line">
              <span className="project-icon"><Icon name={p.id} size={24}/></span>
              <span>{category}</span>
              <Icon name="arrow" size={20}/>
            </div>
            <h2>{p.label}</h2>
            <p>{description}</p>
          </a>;
        })}
      </div>
    </> : <div className="project-empty">
      <h2>No projects assigned</h2>
      <p>Ask your administrator for access. Your projects will appear here.</p>
    </div>}
  </>;
}
