/**
 * Host half of the message-rewind bundle.
 *
 * The whole feature lives in the browser half: the Host already exposes
 * `session.fork` (an exact inclusive event prefix), `session.rename`, and the
 * Conversation draft-initialization face that the Client plugin drives. No Host
 * service, event listener, or tool is contributed here.
 */
export function apply() {}
