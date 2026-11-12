import { gitlabIssuesSync } from '../services/gitlab-issues-sync.js';
import { issueSourceRoutes } from './github-issues.js';

// GitLab Issues sources per project (Wave 6a): the GitHub routes and bodies with `gitlab` in the path.
export const gitlabIssuesRoutes = issueSourceRoutes('gitlab', gitlabIssuesSync);
