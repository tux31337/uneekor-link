// Exit the mock process without closing SQLite or returning a result to the server.
import { Service } from './service.mjs';

process.once('message', ({ path, pc, publisherKey, grantKey, id, release, grant, now, point }) => {
    const service = new Service(path, pc, publisherKey, grantKey);
    service.start(id, release, grant, now, () => {
        if (point === 'before_call') process.exit(41);
        if (point === 'after_call') {
            service.recordCall(id, null);
            process.exit(42);
        }
        return service.recordCall(id, 0);
    });
    process.exit(point === 'after_result' ? 43 : 1);
});
