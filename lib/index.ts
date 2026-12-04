import * as admin from "./admin.js";
import * as editReview from "./editReview.js";
import * as newPost from "./newPost.js";
import * as profileReview from "./profileReview.js";

export async function init(data: Parameters<typeof admin.init>[0]): Promise<void> {
  await admin.init(data);
  await editReview.start();
  await profileReview.start();
  newPost.start();
}

export { addNavigation as addAdminNavigation, addModerationNavigation } from "./admin.js";
export {
  shouldQueue,
  save as saveQueue,
  get as getQueue,
  prepareQueue,
  queued,
  approved as approvedQueue,
  removed as removedQueue,
  remoteTopic,
  remoteReply
} from "./newPost.js";
export { enqueue as edit, purge } from "./editReview.js";
export { enqueue as updateProfile, purgeUser as deleteUser } from "./profileReview.js";
